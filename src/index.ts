import { Ant, type FoodSource, type Nest, type PheromoneCell, type PheromoneType } from "./Ant";

const canvas = document.getElementById("canvas") as HTMLCanvasElement | null;
const ctx = canvas?.getContext("2d");

if (!canvas || !ctx) {
    throw new Error("Canvas initialization failed");
}

const CELL_SIZE = 3;
const INITIAL_ANT_COUNT = 105;
const MAX_ANTS = 10000;
const ANT_UPDATE_BUDGET = 4200;
const ANT_UPDATE_OPTIMIZATION_THRESHOLD = 5000;
const FOOD_SOURCE_COUNT = 10;
const FOOD_SOURCE_BASE_AMOUNT = 750;
const FOOD_SOURCE_AMOUNT_VARIANCE = 900;
const FOOD_RESPAWN_INTERVAL_SECONDS = 30;
const HOME_BASE_EXPAND_THRESHOLD = 500;
const HOME_BASE_SPAWN_COST = 250;
const MAX_HOME_BASES = 16;
const INITIAL_HOME_BASE_FOOD = 150;

const FOOD_DECAY = 0.9975;
const HOME_DECAY = 0.9975;

const FOOD_SPAWN_THRESHOLD = 100;
const FOOD_SPAWN_COST = 8;

let width = window.innerWidth;
let height = window.innerHeight;

let cols = Math.ceil(width / CELL_SIZE);
let rows = Math.ceil(height / CELL_SIZE);
let grid: PheromoneCell[] = [];
let densityGrid: number[] = [];
interface HomeBase extends Nest {
    foodStorage: number;
    spawnBank: number;
}

const homeBases: HomeBase[] = [];

function nestAt(x: number, y: number): HomeBase | null {
    for (let i = 0; i < homeBases.length; i++) {
        const base = homeBases[i];
        const dx = base.x - x;
        const dy = base.y - y;
        if (dx * dx + dy * dy <= base.radius * base.radius) {
            return base;
        }
    }
    return null;
}

const foodSources: FoodSource[] = [];
const ants: Ant[] = [];
const populationHistory: number[] = [];
const POP_HISTORY_MAX = 220;
let popSampleTimer = 0;
let foodSpawnTimer = 0;
let antUpdateCursor = 0;

let lastFrame = performance.now();

const overlayCanvas = document.createElement("canvas");
const overlayCtx = overlayCanvas.getContext("2d");

const clamp = (v: number, min: number, max: number): number => Math.max(min, Math.min(max, v));
const indexFor = (x: number, y: number): number => y * cols + x;

const cellAt = (x: number, y: number): PheromoneCell => {
    const cx = clamp(Math.floor(x / CELL_SIZE), 0, cols - 1);
    const cy = clamp(Math.floor(y / CELL_SIZE), 0, rows - 1);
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

    for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
            const nx = cx + ox;
            const ny = cy + oy;
            if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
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

const cellIndexAt = (x: number, y: number): number => {
    const cx = clamp(Math.floor(x / CELL_SIZE), 0, cols - 1);
    const cy = clamp(Math.floor(y / CELL_SIZE), 0, rows - 1);
    return indexFor(cx, cy);
};

const addPheromone = (x: number, y: number, type: PheromoneType, amount: number, vx = 0, vy = 0, travelTicks = 0): void => {
    const cx = clamp(Math.floor(x / CELL_SIZE), 0, cols - 1);
    const cy = clamp(Math.floor(y / CELL_SIZE), 0, rows - 1);
    const cell = grid[indexFor(cx, cy)];
    const oldStrength = cell[type];
    const maxStrength = 30;
    const nextStrength = clamp(oldStrength + amount, 0, maxStrength);
    cell[type] = nextStrength;
    const costKey = type === "food" ? "foodCost" : "homeCost";
    if (travelTicks > 0) {
        if (oldStrength <= 0.0001 || cell[costKey] <= 0) {
            cell[costKey] = travelTicks;
        } else {
            const blend = clamp(amount / (nextStrength + 1e-6), 0, 1);
            const mixed = cell[costKey] * (1 - blend) + travelTicks * blend;
            cell[costKey] = Math.min(mixed, travelTicks);
        }
    }

    if ((type === "food" || type === "home") && nextStrength > 0) {
        const mag = Math.hypot(vx, vy);
        if (mag > 1e-6) {
            const ux = vx / mag;
            const uy = vy / mag;
            const blend = clamp(amount / (nextStrength + 1e-6), 0, 1);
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

const randomWorldPosition = (): { x: number; y: number } => {
    const margin = 20;
    return {
        x: margin + Math.random() * Math.max(1, width - margin * 2),
        y: margin + Math.random() * Math.max(1, height - margin * 2)
    };
};

function rebuildGrid(): void {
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

function seedFoodSources(): void {
    foodSources.length = 0;
    for (let i = 0; i < FOOD_SOURCE_COUNT; i++) {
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

function nearestHomeBaseIndex(x: number, y: number): number {
    let bestIdx = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < homeBases.length; i++) {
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

function nearestNest(x: number, y: number): HomeBase | null {
    if (homeBases.length === 0) return null;
    return homeBases[nearestHomeBaseIndex(x, y)] ?? null;
}

function getSharedFoodStorage(): number {
    let total = 0;
    for (let i = 0; i < homeBases.length; i++) {
        total += homeBases[i].foodStorage;
    }
    return total;
}

function consumeSharedFood(x: number, y: number, amount: number): number {
    if (amount <= 0 || homeBases.length === 0) return 0;
    const preferred = nearestNest(x, y);
    if (preferred && preferred.foodStorage > 0) {
        const consumed = Math.min(preferred.foodStorage, amount);
        preferred.foodStorage -= consumed;
        return consumed;
    }

    for (let i = 0; i < homeBases.length; i++) {
        const base = homeBases[i];
        if (base.foodStorage <= 0) continue;
        const consumed = Math.min(base.foodStorage, amount);
        base.foodStorage -= consumed;
        return consumed;
    }

    return 0;
}

function spawnHomeBase(): boolean {
    for (let attempt = 0; attempt < 24; attempt++) {
        const p = randomWorldPosition();
        let valid = true;
        for (let i = 0; i < homeBases.length; i++) {
            const b = homeBases[i];
            if (Math.hypot(b.x - p.x, b.y - p.y) < 140) {
                valid = false;
                break;
            }
        }
        if (!valid) continue;
        homeBases.push({ x: p.x, y: p.y, radius: 18, foodStorage: INITIAL_HOME_BASE_FOOD, spawnBank: 0 });
        return true;
    }
    return false;
}

function spawnAnt(x?: number, y?: number): void {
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

function initialize(): void {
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
    for (let i = 0; i < INITIAL_ANT_COUNT; i++) {
        spawnAnt();
    }
}

function resize(): void {
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = width;
    canvas.height = height;
    if (homeBases.length === 0) {
        homeBases.push({ x: width * 0.5, y: height * 0.5, radius: 18, foodStorage: INITIAL_HOME_BASE_FOOD, spawnBank: 0 });
    } else {
        for (let i = 1; i < homeBases.length; i++) {
            homeBases[i].x = clamp(homeBases[i].x, 0, width - 1);
            homeBases[i].y = clamp(homeBases[i].y, 0, height - 1);
        }
    }
    rebuildGrid();
}

function decayPheromones(): void {
    for (let i = 0; i < grid.length; i++) {
        const cell = grid[i];
        cell.food *= FOOD_DECAY;
        cell.home *= HOME_DECAY;
        if (cell.food < 0.01) cell.foodCost = 0;
        if (cell.home < 0.01) cell.homeCost = 0;
        cell.foodVx *= FOOD_DECAY;
        cell.foodVy *= FOOD_DECAY;
        cell.homeVx *= HOME_DECAY;
        cell.homeVy *= HOME_DECAY;
    }
}

function rebuildDensityGrid(): void {
    densityGrid.fill(0);
    for (let i = 0; i < ants.length; i++) {
        const ant = ants[i];
        const cx = clamp(Math.floor(ant.x / CELL_SIZE), 0, cols - 1);
        const cy = clamp(Math.floor(ant.y / CELL_SIZE), 0, rows - 1);
        densityGrid[indexFor(cx, cy)] += 1;
    }
}

function localDensity(x: number, y: number): number {
    const cx = clamp(Math.floor(x / CELL_SIZE), 0, cols - 1);
    const cy = clamp(Math.floor(y / CELL_SIZE), 0, rows - 1);

    let total = 0;
    let weight = 0;

    for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
            const nx = cx + ox;
            const ny = cy + oy;
            if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
            const dist2 = ox * ox + oy * oy;
            const w = 1 / (1 + dist2);
            total += densityGrid[indexFor(nx, ny)] * w;
            weight += w;
        }
    }

    return weight > 0 ? total / weight : 0;
}

function nearestFood(x: number, y: number): FoodSource | null {
    let best: FoodSource | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < foodSources.length; i++) {
        const source = foodSources[i];
        if (source.amount <= 0) continue;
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

function takeFood(source: FoodSource, amount: number): number {
    const taken = Math.min(source.amount, amount);
    source.amount -= taken;
    return taken;
}

function updateFoodSources(dt: number): void {
    foodSpawnTimer += dt;

    for (let i = foodSources.length - 1; i >= 0; i--) {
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

function removeHomeBase(baseIndex: number): void {
    homeBases.splice(baseIndex, 1);
    for (let i = 0; i < ants.length; i++) {
        if (ants[i].colonyId > baseIndex) {
            ants[i].colonyId -= 1;
        }
        if (ants[i].colonyId < 0 || ants[i].colonyId >= homeBases.length) {
            ants[i].colonyId = nearestHomeBaseIndex(ants[i].x, ants[i].y);
        }
    }
}

function updateColonies(dt: number): void {
    for (let i = 0; i < homeBases.length; i++) {
        const base = homeBases[i];
        if (base.foodStorage > FOOD_SPAWN_THRESHOLD && ants.length < MAX_ANTS) {
            const foodSurplus = base.foodStorage - FOOD_SPAWN_THRESHOLD;
            base.spawnBank += foodSurplus * 0.012 * dt;
            while (base.spawnBank >= 1 && base.foodStorage >= FOOD_SPAWN_COST && ants.length < MAX_ANTS) {
                spawnAnt(base.x + (Math.random() - 0.5) * 10, base.y + (Math.random() - 0.5) * 10);
                const newest = ants[ants.length - 1];
                if (newest) newest.colonyId = i;
                base.spawnBank -= 1;
                base.foodStorage -= FOOD_SPAWN_COST;
            }
        }

        while (base.foodStorage > HOME_BASE_EXPAND_THRESHOLD && base.foodStorage >= HOME_BASE_SPAWN_COST && homeBases.length < MAX_HOME_BASES) {
            const created = spawnHomeBase();
            if (!created) break;
            base.foodStorage -= HOME_BASE_SPAWN_COST;
        }
    }

    for (let i = homeBases.length - 1; i >= 0; i--) {
        if (homeBases[i].foodStorage <= 0) {
            removeHomeBase(i);
        }
    }

    if (homeBases.length === 0) {
        initialize();
    }
}

function updatePopulationHistory(dt: number): void {
    popSampleTimer += dt;
    if (popSampleTimer < 0.2) return;
    popSampleTimer = 0;
    populationHistory.push(ants.length);
    if (populationHistory.length > POP_HISTORY_MAX) {
        populationHistory.shift();
    }
}

function updateAnts(dt: number): void {
    rebuildDensityGrid();
    if (ants.length === 0) return;

    const batch =
        ants.length > ANT_UPDATE_OPTIMIZATION_THRESHOLD
            ? Math.min(ANT_UPDATE_BUDGET, ants.length)
            : ants.length;
    const scale = ants.length / batch;
    const scaledDt = dt * scale;
    const start = antUpdateCursor;

    for (let n = 0; n < batch; n++) {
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
            deliverFood: (amount: number, nest: Nest) => {
                const base = nest as HomeBase;
                base.foodStorage += amount;
            },
            random: Math.random
        });
    }

    antUpdateCursor = (start + batch) % Math.max(1, ants.length);

    for (let i = ants.length - 1; i >= 0; i--) {
        if (ants[i].dead) ants.splice(i, 1);
    }
}

function drawPheromoneOverlay(): void {
    if (!overlayCtx) return;
    if (overlayCanvas.width !== cols || overlayCanvas.height !== rows) {
        overlayCanvas.width = cols;
        overlayCanvas.height = rows;
    }
    const image = overlayCtx.createImageData(cols, rows);
    const d = image.data;

    for (let i = 0; i < grid.length; i++) {
        const cell = grid[i];
        const base = i * 4;
        const r = clamp(Math.floor(cell.home * 42), 0, 255);
        const g = clamp(Math.floor(cell.home * 72), 0, 255);
        const b = clamp(Math.floor(cell.food * 86), 0, 255);
        const a = clamp(Math.floor(cell.home * 20 + cell.food * 26), 0, 180);
        d[base] = r;
        d[base + 1] = g;
        d[base + 2] = b;
        d[base + 3] = a;
    }

    overlayCtx.putImageData(image, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(overlayCanvas, 0, 0, width, height);
}

function drawFoodSources(): void {
    for (let i = 0; i < foodSources.length; i++) {
        const source = foodSources[i];
        if (source.amount <= 0) continue;
        const fullness = source.amount / source.maxAmount;
        const radius = 7 + fullness * 11;
        ctx.beginPath();
        ctx.fillStyle = "#65a30d";
        ctx.arc(source.x, source.y, radius, 0, Math.PI * 2);
        ctx.fill();
    }
}

function drawNest(): void {
    for (let i = 0; i < homeBases.length; i++) {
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

function drawAnts(): void {
    for (let i = 0; i < ants.length; i++) {
        ants[i].draw(ctx);
    }
}

function drawHud(): void {
    let totalFood = 0;
    for (let i = 0; i < homeBases.length; i++) {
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

function drawPopulationChart(): void {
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

    if (populationHistory.length < 2) return;

    let minPop = Number.POSITIVE_INFINITY;
    let maxPop = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < populationHistory.length; i++) {
        const p = populationHistory[i];
        if (p < minPop) minPop = p;
        if (p > maxPop) maxPop = p;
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
    for (let i = 0; i < populationHistory.length; i++) {
        const t = i / (populationHistory.length - 1);
        const px = gx + t * gw;
        const normalized = (populationHistory[i] - minPop) / (maxPop - minPop);
        const py = gy + gh - normalized * gh;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
    }
    ctx.stroke();

    ctx.fillStyle = "#94a3b8";
    ctx.font = "10px monospace";
    ctx.fillText(`${minPop}`, gx, gy + gh - 2);
    ctx.fillText(`${maxPop}`, gx, gy + 10);
    ctx.fillText(`${ants.length}`, gx + gw - 26, gy + 10);
}

function frame(now: number): void {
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
