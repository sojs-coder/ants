// src/Ant.ts
var TAU = Math.PI * 2;
var HUNGER_REFILL_COST = 1;
var FOOD_SMELL_RADIUS = 42;
var TRAIL_SIGNAL_STRONG_THRESHOLD = 0.75;
var clamp = (v, min, max) => Math.max(min, Math.min(max, v));
var sqDist = (x1, y1, x2, y2) => {
  const dx = x2 - x1;
  const dy = y2 - y1;
  return dx * dx + dy * dy;
};

class Ant {
  x;
  y;
  heading;
  colonyId;
  health = 100;
  energy = 100;
  hunger = 0;
  carryingFood = false;
  state = "SEARCHING";
  speed = 42;
  turnRate = 5;
  age = 0;
  size = 2;
  loopPressure = 0;
  recentPath = [];
  recentTrailVectors = [];
  ownHomeTrailCells = new Set;
  ownFoodTrailCells = new Set;
  movementMemorySize = 14;
  trailTrendMemorySize = 10;
  ticksFromBase = 0;
  ticksFromFood = 0;
  constructor(x, y, colonyId) {
    this.x = x;
    this.y = y;
    this.colonyId = colonyId;
    this.heading = Math.random() * TAU;
  }
  get dead() {
    return this.health <= 0;
  }
  tick(ctx) {
    if (this.dead)
      return;
    const hungryThreshold = this.getHungryThreshold(ctx);
    const deathThreshold = hungryThreshold * 2;
    this.age += ctx.dt;
    this.hunger += ctx.dt;
    this.energy = clamp(this.energy - 3 * ctx.dt, 0, 100);
    if (this.hunger >= deathThreshold) {
      this.health = 0;
    }
    if (this.age > 300) {
      this.health -= 0.5 * ctx.dt;
    }
    if (this.dead)
      return;
    const here = ctx.getCell(this.x, this.y);
    const currentNest = ctx.nestAt(this.x, this.y);
    const nearestFood = ctx.nearestFood(this.x, this.y);
    const tickUnits = ctx.dt * 60;
    if (currentNest) {
      this.ticksFromBase = 0;
    } else if (!this.carryingFood) {
      this.ticksFromBase += tickUnits;
    }
    if (this.carryingFood && currentNest) {
      this.carryingFood = false;
      this.state = "SEARCHING";
      this.energy = clamp(this.energy + 30, 0, 100);
      ctx.deliverFood(1, currentNest);
      this.ticksFromFood = 0;
    }
    if (currentNest && this.hunger >= hungryThreshold) {
      const consumed = ctx.consumeSharedFood(this.x, this.y, HUNGER_REFILL_COST);
      if (consumed >= HUNGER_REFILL_COST) {
        this.hunger = 0;
        this.energy = clamp(this.energy + 40, 0, 100);
      }
    }
    if (!this.carryingFood && nearestFood && sqDist(this.x, this.y, nearestFood.x, nearestFood.y) <= 36) {
      const taken = ctx.takeFood(nearestFood, 1);
      if (taken > 0) {
        this.carryingFood = true;
        this.state = "CARRYING_FOOD";
        this.hunger = clamp(this.hunger - 12, 0, 200);
        this.ticksFromFood = 0;
      }
    }
    const hungry = this.hunger >= hungryThreshold;
    const colonyHasFood = ctx.getSharedFoodStorage() >= HUNGER_REFILL_COST;
    if (!this.carryingFood)
      this.state = hungry && colonyHasFood ? "RETURNING_HOME" : "SEARCHING";
    if (this.carryingFood) {
      this.state = "CARRYING_FOOD";
    }
    const cellIndex = ctx.cellIndexAt(this.x, this.y);
    if (this.state === "SEARCHING") {
      if (!this.ownHomeTrailCells.has(cellIndex)) {
        ctx.addPheromone(this.x, this.y, "home", 0.24, Math.cos(this.heading), Math.sin(this.heading), this.ticksFromBase);
        this.ownHomeTrailCells.add(cellIndex);
      }
    } else if (this.state === "CARRYING_FOOD") {
      if (!this.ownFoodTrailCells.has(cellIndex)) {
        ctx.addPheromone(this.x, this.y, "food", 0.36, Math.cos(this.heading), Math.sin(this.heading), this.ticksFromFood);
        this.ownFoodTrailCells.add(cellIndex);
      }
      this.ticksFromFood += tickUnits;
    } else {
      if (!this.ownHomeTrailCells.has(cellIndex)) {
        ctx.addPheromone(this.x, this.y, "home", 0.16, Math.cos(this.heading), Math.sin(this.heading), this.ticksFromBase);
        this.ownHomeTrailCells.add(cellIndex);
      }
    }
    const currentTrail = this.targetTrailVector(here);
    this.pushTrailVector(currentTrail.x, currentTrail.y);
    const desiredHeading = this.chooseHeading(ctx, hungry);
    const maxTurn = this.turnRate * ctx.dt;
    let diff = desiredHeading - this.heading;
    while (diff > Math.PI)
      diff -= TAU;
    while (diff < -Math.PI)
      diff += TAU;
    diff = clamp(diff, -maxTurn, maxTurn);
    this.heading += diff;
    const pace = this.state === "CARRYING_FOOD" ? 0.92 : 1;
    const move = this.speed * pace * ctx.dt;
    this.x += Math.cos(this.heading) * move;
    this.y += Math.sin(this.heading) * move;
    this.x = clamp(this.x, 0, ctx.width - 1);
    this.y = clamp(this.y, 0, ctx.height - 1);
    this.recentPath.push({ x: this.x, y: this.y });
    if (this.recentPath.length > this.movementMemorySize) {
      this.recentPath.shift();
    }
    if (this.recentPath.length >= 6) {
      const anchor = this.recentPath[0];
      const loopDist = Math.sqrt(sqDist(anchor.x, anchor.y, this.x, this.y));
      if (loopDist < 5) {
        this.loopPressure = clamp(this.loopPressure + 1.8 * ctx.dt, 0, 2.5);
      } else {
        this.loopPressure = clamp(this.loopPressure - 1.4 * ctx.dt, 0, 2.5);
      }
      if (this.loopPressure > 1.8) {
        this.heading += (ctx.random() - 0.5) * Math.PI * 0.28;
      }
    }
  }
  chooseHeading(ctx, hungry) {
    const optimizedSteering = ctx.antCount > ctx.optimizationThreshold;
    const candidates = optimizedSteering ? 24 : 20;
    const sampleDistance = 15;
    const trend = this.averageTrailTrend();
    const trendMag = Math.hypot(trend.x, trend.y);
    const tx = trendMag > 0.000001 ? trend.x / trendMag : 0;
    const ty = trendMag > 0.000001 ? trend.y / trendMag : 0;
    const currentHx = Math.cos(this.heading);
    const currentHy = Math.sin(this.heading);
    const nearestFood = ctx.nearestFood(this.x, this.y);
    const foodDx = nearestFood ? nearestFood.x - this.x : 0;
    const foodDy = nearestFood ? nearestFood.y - this.y : 0;
    const foodDist = nearestFood ? Math.hypot(foodDx, foodDy) : Number.POSITIVE_INFINITY;
    const currentCell = ctx.getCell(this.x, this.y);
    const localTrailSignal = this.state === "SEARCHING" ? currentCell.food : currentCell.home;
    const currentTrailCost = this.state === "SEARCHING" ? currentCell.foodCost : currentCell.homeCost;
    const trailSignal = Math.max(localTrailSignal, trendMag);
    const trailConfidence = clamp(trailSignal / TRAIL_SIGNAL_STRONG_THRESHOLD, 0, 1);
    const explorationScale = optimizedSteering ? 0.45 : 1.1;
    const scoreNoiseScale = (1 - trailConfidence) * explorationScale + 0.16;
    let bestHeading = this.heading;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let i = 0;i < candidates; i++) {
      const offset = i / candidates * TAU;
      const heading = this.heading + offset;
      const sx = clamp(this.x + Math.cos(heading) * sampleDistance, 0, ctx.width - 1);
      const sy = clamp(this.y + Math.sin(heading) * sampleDistance, 0, ctx.height - 1);
      const cell = ctx.getCell(sx, sy);
      const density = ctx.localDensity(sx, sy);
      const hdx = Math.cos(heading);
      const hdy = Math.sin(heading);
      let score = 0;
      if (this.state === "SEARCHING") {
        score += this.reverseTrailAlignment(hdx, hdy, -cell.foodVx, -cell.foodVy, cell.food, 4.3);
        score += this.preferLowerTravelCost(currentTrailCost, cell.foodCost, cell.food, optimizedSteering ? 2.4 : 1.8);
        score -= 0.38 * density;
      } else if (this.state === "CARRYING_FOOD") {
        score += this.reverseTrailAlignment(hdx, hdy, -cell.homeVx, -cell.homeVy, cell.home, 4.6);
        score += this.preferLowerTravelCost(currentTrailCost, cell.homeCost, cell.home, optimizedSteering ? 2.8 : 2.2);
        score -= 0.45 * density;
      } else {
        score += this.reverseTrailAlignment(hdx, hdy, -cell.homeVx, -cell.homeVy, cell.home, 4.9);
        score += this.preferLowerTravelCost(currentTrailCost, cell.homeCost, cell.home, optimizedSteering ? 3.1 : 2.4);
        score -= 0.48 * density;
      }
      if (trendMag > 0.000001) {
        score += (hdx * tx + hdy * ty) * (optimizedSteering ? 5.2 : 3.2);
      }
      score += (hdx * currentHx + hdy * currentHy) * (optimizedSteering ? 1.9 : 0.9);
      if (this.state === "SEARCHING" && !optimizedSteering) {
        score += (ctx.random() - 0.5) * 1.6;
      }
      score += (ctx.random() - 0.5) * scoreNoiseScale;
      if (hungry) {
        score += 1.8 * Math.log(1 + cell.home);
        score += 0.9 * Math.log(1 + cell.food);
      }
      if (this.state === "SEARCHING" && nearestFood && foodDist <= FOOD_SMELL_RADIUS) {
        const invFoodDist = foodDist > 0.000001 ? 1 / foodDist : 1;
        const toFoodX = foodDx * invFoodDist;
        const toFoodY = foodDy * invFoodDist;
        const foodAlign = hdx * toFoodX + hdy * toFoodY;
        score += foodAlign * 11;
      }
      if (this.recentPath.some((p) => sqDist(p.x, p.y, sx, sy) < 16)) {
        score -= 0.7;
      }
      if (score > bestScore) {
        bestScore = score;
        bestHeading = heading;
      }
    }
    const hasTrailSignal = trendMag > 0.18 || localTrailSignal > 0.15;
    const noiseScale = hasTrailSignal ? optimizedSteering ? 0.014 : 0.03 : optimizedSteering ? 0.028 : 0.07;
    return bestHeading + (ctx.random() - 0.5) * noiseScale;
  }
  preferLowerTravelCost(currentCost, candidateCost, candidateStrength, gain) {
    if (candidateStrength <= 0.03 || candidateCost <= 0)
      return 0;
    if (currentCost <= 0) {
      return gain / (1 + candidateCost * 0.1);
    }
    return (currentCost - candidateCost) * gain * 0.08;
  }
  reverseTrailAlignment(headingX, headingY, trailX, trailY, trailStrength, gain) {
    const mag = Math.hypot(trailX, trailY);
    if (mag < 0.000001 || trailStrength <= 0)
      return 0;
    const tx = trailX / mag;
    const ty = trailY / mag;
    const alignment = headingX * tx + headingY * ty;
    return alignment * gain * Math.log(1 + trailStrength);
  }
  targetTrailVector(cell) {
    if (this.state === "SEARCHING") {
      return { x: -cell.foodVx, y: -cell.foodVy };
    }
    if (this.state === "CARRYING_FOOD" || this.state === "RETURNING_HOME") {
      return { x: -cell.homeVx, y: -cell.homeVy };
    }
    return { x: 0, y: 0 };
  }
  pushTrailVector(x, y) {
    this.recentTrailVectors.push({ x, y });
    if (this.recentTrailVectors.length > this.trailTrendMemorySize) {
      this.recentTrailVectors.shift();
    }
  }
  averageTrailTrend() {
    if (this.recentTrailVectors.length === 0)
      return { x: 0, y: 0 };
    let sx = 0;
    let sy = 0;
    for (let i = 0;i < this.recentTrailVectors.length; i++) {
      sx += this.recentTrailVectors[i].x;
      sy += this.recentTrailVectors[i].y;
    }
    const n = this.recentTrailVectors.length;
    return { x: sx / n, y: sy / n };
  }
  getHungryThreshold(ctx) {
    const longestAxis = Math.max(ctx.width, ctx.height);
    return longestAxis / this.speed;
  }
  draw(ctx) {
    if (this.dead)
      return;
    if (this.state === "SEARCHING")
      ctx.fillStyle = "#1f2937";
    else if (this.state === "CARRYING_FOOD")
      ctx.fillStyle = "#f97316";
    else
      ctx.fillStyle = "#0ea5e9";
    ctx.fillRect(this.x, this.y, this.size, this.size);
  }
}

// src/index.ts
var canvas = document.getElementById("canvas");
var ctx = canvas?.getContext("2d");
if (!canvas || !ctx) {
  throw new Error("Canvas initialization failed");
}
var CELL_SIZE = 3;
var INITIAL_ANT_COUNT = 105;
var MAX_ANTS = 1e4;
var ANT_UPDATE_BUDGET = 4200;
var ANT_UPDATE_OPTIMIZATION_THRESHOLD = 5000;
var FOOD_SOURCE_COUNT = 10;
var FOOD_SOURCE_BASE_AMOUNT = 750;
var FOOD_SOURCE_AMOUNT_VARIANCE = 900;
var FOOD_RESPAWN_INTERVAL_SECONDS = 30;
var HOME_BASE_EXPAND_THRESHOLD = 500;
var HOME_BASE_SPAWN_COST = 250;
var MAX_HOME_BASES = 16;
var INITIAL_HOME_BASE_FOOD = 150;
var FOOD_DECAY = 0.9975;
var HOME_DECAY = 0.9975;
var FOOD_SPAWN_THRESHOLD = 100;
var FOOD_SPAWN_COST = 8;
var width = window.innerWidth;
var height = window.innerHeight;
var cols = Math.ceil(width / CELL_SIZE);
var rows = Math.ceil(height / CELL_SIZE);
var grid = [];
var densityGrid = [];
var homeBases = [];
function nestAt(x, y) {
  for (let i = 0;i < homeBases.length; i++) {
    const base = homeBases[i];
    const dx = base.x - x;
    const dy = base.y - y;
    if (dx * dx + dy * dy <= base.radius * base.radius) {
      return base;
    }
  }
  return null;
}
var foodSources = [];
var ants = [];
var populationHistory = [];
var POP_HISTORY_MAX = 220;
var popSampleTimer = 0;
var foodSpawnTimer = 0;
var antUpdateCursor = 0;
var lastFrame = performance.now();
var overlayCanvas = document.createElement("canvas");
var overlayCtx = overlayCanvas.getContext("2d");
var clamp2 = (v, min, max) => Math.max(min, Math.min(max, v));
var indexFor = (x, y) => y * cols + x;
var cellAt = (x, y) => {
  const cx = clamp2(Math.floor(x / CELL_SIZE), 0, cols - 1);
  const cy = clamp2(Math.floor(y / CELL_SIZE), 0, rows - 1);
  let food = 0;
  let home = 0;
  let foodCost = 0;
  let homeCost = 0;
  let foodCostWeight = 0;
  let homeCostWeight = 0;
  let foodVx = 0;
  let foodVy = 0;
  let homeVx = 0;
  let homeVy = 0;
  let weightSum = 0;
  for (let oy = -1;oy <= 1; oy++) {
    for (let ox = -1;ox <= 1; ox++) {
      const nx = cx + ox;
      const ny = cy + oy;
      if (nx < 0 || nx >= cols || ny < 0 || ny >= rows)
        continue;
      const dist2 = ox * ox + oy * oy;
      const w = 1 / (1 + dist2);
      const cell = grid[indexFor(nx, ny)];
      food += cell.food * w;
      home += cell.home * w;
      foodVx += cell.foodVx * w;
      foodVy += cell.foodVy * w;
      homeVx += cell.homeVx * w;
      homeVy += cell.homeVy * w;
      if (cell.food > 0.01 && cell.foodCost > 0) {
        foodCost += cell.foodCost * w;
        foodCostWeight += w;
      }
      if (cell.home > 0.01 && cell.homeCost > 0) {
        homeCost += cell.homeCost * w;
        homeCostWeight += w;
      }
      weightSum += w;
    }
  }
  if (weightSum <= 0) {
    return { food: 0, home: 0, foodCost: 0, homeCost: 0, foodVx: 0, foodVy: 0, homeVx: 0, homeVy: 0 };
  }
  return {
    food: food / weightSum,
    home: home / weightSum,
    foodCost: foodCostWeight > 0 ? foodCost / foodCostWeight : 0,
    homeCost: homeCostWeight > 0 ? homeCost / homeCostWeight : 0,
    foodVx: foodVx / weightSum,
    foodVy: foodVy / weightSum,
    homeVx: homeVx / weightSum,
    homeVy: homeVy / weightSum
  };
};
var cellIndexAt = (x, y) => {
  const cx = clamp2(Math.floor(x / CELL_SIZE), 0, cols - 1);
  const cy = clamp2(Math.floor(y / CELL_SIZE), 0, rows - 1);
  return indexFor(cx, cy);
};
var addPheromone = (x, y, type, amount, vx = 0, vy = 0, travelTicks = 0) => {
  const cx = clamp2(Math.floor(x / CELL_SIZE), 0, cols - 1);
  const cy = clamp2(Math.floor(y / CELL_SIZE), 0, rows - 1);
  const cell = grid[indexFor(cx, cy)];
  const oldStrength = cell[type];
  const maxStrength = 30;
  const nextStrength = clamp2(oldStrength + amount, 0, maxStrength);
  cell[type] = nextStrength;
  const costKey = type === "food" ? "foodCost" : "homeCost";
  if (travelTicks > 0) {
    if (oldStrength <= 0.0001 || cell[costKey] <= 0) {
      cell[costKey] = travelTicks;
    } else {
      const blend = clamp2(amount / (nextStrength + 0.000001), 0, 1);
      const mixed = cell[costKey] * (1 - blend) + travelTicks * blend;
      cell[costKey] = Math.min(mixed, travelTicks);
    }
  }
  if ((type === "food" || type === "home") && nextStrength > 0) {
    const mag = Math.hypot(vx, vy);
    if (mag > 0.000001) {
      const ux = vx / mag;
      const uy = vy / mag;
      const blend = clamp2(amount / (nextStrength + 0.000001), 0, 1);
      if (type === "food") {
        cell.foodVx = cell.foodVx * (1 - blend) + ux * blend;
        cell.foodVy = cell.foodVy * (1 - blend) + uy * blend;
      } else {
        cell.homeVx = cell.homeVx * (1 - blend) + ux * blend;
        cell.homeVy = cell.homeVy * (1 - blend) + uy * blend;
      }
    }
  }
};
var randomWorldPosition = () => {
  const margin = 20;
  return {
    x: margin + Math.random() * Math.max(1, width - margin * 2),
    y: margin + Math.random() * Math.max(1, height - margin * 2)
  };
};
function rebuildGrid() {
  cols = Math.ceil(width / CELL_SIZE);
  rows = Math.ceil(height / CELL_SIZE);
  grid = Array.from({ length: cols * rows }, () => ({
    food: 0,
    home: 0,
    foodCost: 0,
    homeCost: 0,
    foodVx: 0,
    foodVy: 0,
    homeVx: 0,
    homeVy: 0
  }));
  densityGrid = new Array(cols * rows).fill(0);
  overlayCanvas.width = cols;
  overlayCanvas.height = rows;
}
function seedFoodSources() {
  foodSources.length = 0;
  for (let i = 0;i < FOOD_SOURCE_COUNT; i++) {
    const p = randomWorldPosition();
    const maxAmount = FOOD_SOURCE_BASE_AMOUNT + Math.random() * FOOD_SOURCE_AMOUNT_VARIANCE;
    foodSources.push({
      x: p.x,
      y: p.y,
      amount: maxAmount * 0.8,
      maxAmount
    });
  }
}
function nearestHomeBaseIndex(x, y) {
  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0;i < homeBases.length; i++) {
    const base = homeBases[i];
    const dx = base.x - x;
    const dy = base.y - y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestDist) {
      bestDist = d2;
      bestIdx = i;
    }
  }
  return bestIdx;
}
function nearestNest(x, y) {
  if (homeBases.length === 0)
    return null;
  return homeBases[nearestHomeBaseIndex(x, y)] ?? null;
}
function getSharedFoodStorage() {
  let total = 0;
  for (let i = 0;i < homeBases.length; i++) {
    total += homeBases[i].foodStorage;
  }
  return total;
}
function consumeSharedFood(x, y, amount) {
  if (amount <= 0 || homeBases.length === 0)
    return 0;
  const preferred = nearestNest(x, y);
  if (preferred && preferred.foodStorage > 0) {
    const consumed = Math.min(preferred.foodStorage, amount);
    preferred.foodStorage -= consumed;
    return consumed;
  }
  for (let i = 0;i < homeBases.length; i++) {
    const base = homeBases[i];
    if (base.foodStorage <= 0)
      continue;
    const consumed = Math.min(base.foodStorage, amount);
    base.foodStorage -= consumed;
    return consumed;
  }
  return 0;
}
function spawnHomeBase() {
  for (let attempt = 0;attempt < 24; attempt++) {
    const p = randomWorldPosition();
    let valid = true;
    for (let i = 0;i < homeBases.length; i++) {
      const b = homeBases[i];
      if (Math.hypot(b.x - p.x, b.y - p.y) < 140) {
        valid = false;
        break;
      }
    }
    if (!valid)
      continue;
    homeBases.push({ x: p.x, y: p.y, radius: 18, foodStorage: INITIAL_HOME_BASE_FOOD, spawnBank: 0 });
    return true;
  }
  return false;
}
function spawnAnt(x, y) {
  const base = homeBases[Math.floor(Math.random() * homeBases.length)] ?? {
    x: width * 0.5,
    y: height * 0.5,
    radius: 18,
    foodStorage: INITIAL_HOME_BASE_FOOD,
    spawnBank: 0
  };
  const px = x ?? base.x + (Math.random() - 0.5) * 10;
  const py = y ?? base.y + (Math.random() - 0.5) * 10;
  const homeBaseId = nearestHomeBaseIndex(px, py);
  ants.push(new Ant(px, py, homeBaseId));
}
function initialize() {
  homeBases.length = 0;
  homeBases.push({
    x: width * 0.5,
    y: height * 0.5,
    radius: 18,
    foodStorage: INITIAL_HOME_BASE_FOOD,
    spawnBank: 0
  });
  rebuildGrid();
  seedFoodSources();
  ants.length = 0;
  for (let i = 0;i < INITIAL_ANT_COUNT; i++) {
    spawnAnt();
  }
}
function resize() {
  width = window.innerWidth;
  height = window.innerHeight;
  canvas.width = width;
  canvas.height = height;
  if (homeBases.length === 0) {
    homeBases.push({ x: width * 0.5, y: height * 0.5, radius: 18, foodStorage: INITIAL_HOME_BASE_FOOD, spawnBank: 0 });
  } else {
    for (let i = 1;i < homeBases.length; i++) {
      homeBases[i].x = clamp2(homeBases[i].x, 0, width - 1);
      homeBases[i].y = clamp2(homeBases[i].y, 0, height - 1);
    }
  }
  rebuildGrid();
}
function decayPheromones() {
  for (let i = 0;i < grid.length; i++) {
    const cell = grid[i];
    cell.food *= FOOD_DECAY;
    cell.home *= HOME_DECAY;
    if (cell.food < 0.01)
      cell.foodCost = 0;
    if (cell.home < 0.01)
      cell.homeCost = 0;
    cell.foodVx *= FOOD_DECAY;
    cell.foodVy *= FOOD_DECAY;
    cell.homeVx *= HOME_DECAY;
    cell.homeVy *= HOME_DECAY;
  }
}
function rebuildDensityGrid() {
  densityGrid.fill(0);
  for (let i = 0;i < ants.length; i++) {
    const ant = ants[i];
    const cx = clamp2(Math.floor(ant.x / CELL_SIZE), 0, cols - 1);
    const cy = clamp2(Math.floor(ant.y / CELL_SIZE), 0, rows - 1);
    densityGrid[indexFor(cx, cy)] += 1;
  }
}
function localDensity(x, y) {
  const cx = clamp2(Math.floor(x / CELL_SIZE), 0, cols - 1);
  const cy = clamp2(Math.floor(y / CELL_SIZE), 0, rows - 1);
  let total = 0;
  let weight = 0;
  for (let oy = -1;oy <= 1; oy++) {
    for (let ox = -1;ox <= 1; ox++) {
      const nx = cx + ox;
      const ny = cy + oy;
      if (nx < 0 || nx >= cols || ny < 0 || ny >= rows)
        continue;
      const dist2 = ox * ox + oy * oy;
      const w = 1 / (1 + dist2);
      total += densityGrid[indexFor(nx, ny)] * w;
      weight += w;
    }
  }
  return weight > 0 ? total / weight : 0;
}
function nearestFood(x, y) {
  let best = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0;i < foodSources.length; i++) {
    const source = foodSources[i];
    if (source.amount <= 0)
      continue;
    const dx = source.x - x;
    const dy = source.y - y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestDist) {
      bestDist = d2;
      best = source;
    }
  }
  return best;
}
function takeFood(source, amount) {
  const taken = Math.min(source.amount, amount);
  source.amount -= taken;
  return taken;
}
function updateFoodSources(dt) {
  foodSpawnTimer += dt;
  for (let i = foodSources.length - 1;i >= 0; i--) {
    if (foodSources[i].amount <= 0) {
      foodSources.splice(i, 1);
    }
  }
  while (foodSpawnTimer >= FOOD_RESPAWN_INTERVAL_SECONDS) {
    const p = randomWorldPosition();
    const maxAmount = FOOD_SOURCE_BASE_AMOUNT + Math.random() * FOOD_SOURCE_AMOUNT_VARIANCE;
    foodSources.push({
      x: p.x,
      y: p.y,
      amount: maxAmount,
      maxAmount
    });
    foodSpawnTimer -= FOOD_RESPAWN_INTERVAL_SECONDS;
  }
}
function removeHomeBase(baseIndex) {
  homeBases.splice(baseIndex, 1);
  for (let i = 0;i < ants.length; i++) {
    if (ants[i].colonyId > baseIndex) {
      ants[i].colonyId -= 1;
    }
    if (ants[i].colonyId < 0 || ants[i].colonyId >= homeBases.length) {
      ants[i].colonyId = nearestHomeBaseIndex(ants[i].x, ants[i].y);
    }
  }
}
function updateColonies(dt) {
  for (let i = 0;i < homeBases.length; i++) {
    const base = homeBases[i];
    if (base.foodStorage > FOOD_SPAWN_THRESHOLD && ants.length < MAX_ANTS) {
      const foodSurplus = base.foodStorage - FOOD_SPAWN_THRESHOLD;
      base.spawnBank += foodSurplus * 0.012 * dt;
      while (base.spawnBank >= 1 && base.foodStorage >= FOOD_SPAWN_COST && ants.length < MAX_ANTS) {
        spawnAnt(base.x + (Math.random() - 0.5) * 10, base.y + (Math.random() - 0.5) * 10);
        const newest = ants[ants.length - 1];
        if (newest)
          newest.colonyId = i;
        base.spawnBank -= 1;
        base.foodStorage -= FOOD_SPAWN_COST;
      }
    }
    while (base.foodStorage > HOME_BASE_EXPAND_THRESHOLD && base.foodStorage >= HOME_BASE_SPAWN_COST && homeBases.length < MAX_HOME_BASES) {
      const created = spawnHomeBase();
      if (!created)
        break;
      base.foodStorage -= HOME_BASE_SPAWN_COST;
    }
  }
  for (let i = homeBases.length - 1;i >= 0; i--) {
    if (homeBases[i].foodStorage <= 0) {
      removeHomeBase(i);
    }
  }
  if (homeBases.length === 0) {
    initialize();
  }
}
function updatePopulationHistory(dt) {
  popSampleTimer += dt;
  if (popSampleTimer < 0.2)
    return;
  popSampleTimer = 0;
  populationHistory.push(ants.length);
  if (populationHistory.length > POP_HISTORY_MAX) {
    populationHistory.shift();
  }
}
function updateAnts(dt) {
  rebuildDensityGrid();
  if (ants.length === 0)
    return;
  const batch = ants.length > ANT_UPDATE_OPTIMIZATION_THRESHOLD ? Math.min(ANT_UPDATE_BUDGET, ants.length) : ants.length;
  const scale = ants.length / batch;
  const scaledDt = dt * scale;
  const start = antUpdateCursor;
  for (let n = 0;n < batch; n++) {
    const i = (start + n) % ants.length;
    const ant = ants[i];
    ant.tick({
      dt: scaledDt,
      width,
      height,
      antCount: ants.length,
      optimizationThreshold: ANT_UPDATE_OPTIMIZATION_THRESHOLD,
      getCell: cellAt,
      cellIndexAt,
      addPheromone,
      nearestFood,
      nestAt,
      getSharedFoodStorage,
      localDensity,
      takeFood,
      consumeSharedFood,
      deliverFood: (amount, nest) => {
        const base = nest;
        base.foodStorage += amount;
      },
      random: Math.random
    });
  }
  antUpdateCursor = (start + batch) % Math.max(1, ants.length);
  for (let i = ants.length - 1;i >= 0; i--) {
    if (ants[i].dead)
      ants.splice(i, 1);
  }
}
function drawPheromoneOverlay() {
  if (!overlayCtx)
    return;
  if (overlayCanvas.width !== cols || overlayCanvas.height !== rows) {
    overlayCanvas.width = cols;
    overlayCanvas.height = rows;
  }
  const image = overlayCtx.createImageData(cols, rows);
  const d = image.data;
  for (let i = 0;i < grid.length; i++) {
    const cell = grid[i];
    const base = i * 4;
    const r = clamp2(Math.floor(cell.home * 42), 0, 255);
    const g = clamp2(Math.floor(cell.home * 72), 0, 255);
    const b = clamp2(Math.floor(cell.food * 86), 0, 255);
    const a = clamp2(Math.floor(cell.home * 20 + cell.food * 26), 0, 180);
    d[base] = r;
    d[base + 1] = g;
    d[base + 2] = b;
    d[base + 3] = a;
  }
  overlayCtx.putImageData(image, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(overlayCanvas, 0, 0, width, height);
}
function drawFoodSources() {
  for (let i = 0;i < foodSources.length; i++) {
    const source = foodSources[i];
    if (source.amount <= 0)
      continue;
    const fullness = source.amount / source.maxAmount;
    const radius = 7 + fullness * 11;
    ctx.beginPath();
    ctx.fillStyle = "#65a30d";
    ctx.arc(source.x, source.y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
}
function drawNest() {
  for (let i = 0;i < homeBases.length; i++) {
    const nest = homeBases[i];
    ctx.beginPath();
    ctx.fillStyle = "#c084fc";
    ctx.arc(nest.x, nest.y, nest.radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.strokeStyle = "#7c3aed";
    ctx.lineWidth = 2;
    ctx.arc(nest.x, nest.y, nest.radius + 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#000000";
    ctx.font = "11px monospace";
    ctx.textAlign = "center";
    ctx.fillText(`${Math.floor(nest.foodStorage)}`, nest.x, nest.y - nest.radius - 10);
    ctx.textAlign = "left";
  }
}
function drawAnts() {
  for (let i = 0;i < ants.length; i++) {
    ants[i].draw(ctx);
  }
}
function drawHud() {
  let totalFood = 0;
  for (let i = 0;i < homeBases.length; i++) {
    totalFood += homeBases[i].foodStorage;
  }
  ctx.fillStyle = "rgba(15, 23, 42, 0.82)";
  ctx.fillRect(12, 12, 248, 110);
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "12px monospace";
  ctx.fillText(`ants: ${ants.length}`, 20, 34);
  ctx.fillText(`total food: ${totalFood.toFixed(1)}`, 20, 54);
  ctx.fillText(`home bases: ${homeBases.length}`, 20, 74);
  ctx.fillText(`update budget: ${ANT_UPDATE_BUDGET}`, 20, 94);
  ctx.fillText(`food respawn: ${FOOD_RESPAWN_INTERVAL_SECONDS}s`, 20, 114);
}
function drawPopulationChart() {
  const chartW = 260;
  const chartH = 110;
  const x = width - chartW - 14;
  const y = 14;
  const pad = 10;
  ctx.fillStyle = "rgba(15, 23, 42, 0.86)";
  ctx.fillRect(x, y, chartW, chartH);
  ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, chartW - 1, chartH - 1);
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "12px monospace";
  ctx.fillText("Population", x + pad, y + 16);
  if (populationHistory.length < 2)
    return;
  let minPop = Number.POSITIVE_INFINITY;
  let maxPop = Number.NEGATIVE_INFINITY;
  for (let i = 0;i < populationHistory.length; i++) {
    const p = populationHistory[i];
    if (p < minPop)
      minPop = p;
    if (p > maxPop)
      maxPop = p;
  }
  if (minPop === maxPop) {
    minPop -= 1;
    maxPop += 1;
  }
  const gx = x + pad;
  const gy = y + 24;
  const gw = chartW - pad * 2;
  const gh = chartH - 34;
  ctx.strokeStyle = "rgba(100, 116, 139, 0.4)";
  ctx.beginPath();
  ctx.moveTo(gx, gy + gh);
  ctx.lineTo(gx + gw, gy + gh);
  ctx.stroke();
  ctx.strokeStyle = "#22d3ee";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let i = 0;i < populationHistory.length; i++) {
    const t = i / (populationHistory.length - 1);
    const px = gx + t * gw;
    const normalized = (populationHistory[i] - minPop) / (maxPop - minPop);
    const py = gy + gh - normalized * gh;
    if (i === 0)
      ctx.moveTo(px, py);
    else
      ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.fillStyle = "#94a3b8";
  ctx.font = "10px monospace";
  ctx.fillText(`${minPop}`, gx, gy + gh - 2);
  ctx.fillText(`${maxPop}`, gx, gy + 10);
  ctx.fillText(`${ants.length}`, gx + gw - 26, gy + 10);
}
function frame(now) {
  const dt = Math.min((now - lastFrame) / 1000, 0.05);
  lastFrame = now;
  ctx.clearRect(0, 0, width, height);
  decayPheromones();
  updateFoodSources(dt);
  updateAnts(dt);
  updateColonies(dt);
  updatePopulationHistory(dt);
  drawPheromoneOverlay();
  drawFoodSources();
  drawNest();
  drawAnts();
  drawHud();
  drawPopulationChart();
  requestAnimationFrame(frame);
}
window.addEventListener("resize", resize);
window.addEventListener("load", () => {
  resize();
  initialize();
  lastFrame = performance.now();
  requestAnimationFrame(frame);
});
