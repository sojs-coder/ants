export type AntState = "SEARCHING" | "CARRYING_FOOD" | "RETURNING_HOME";

export interface PheromoneCell {
    food: number;
    home: number;
    foodCost: number;
    homeCost: number;
    foodVx: number;
    foodVy: number;
    homeVx: number;
    homeVy: number;
}

export type PheromoneType = "food" | "home";

export interface FoodSource {
    x: number;
    y: number;
    amount: number;
    maxAmount: number;
}

export interface Nest {
    x: number;
    y: number;
    radius: number;
}

export interface AntTickContext {
    dt: number;
    width: number;
    height: number;
    antCount: number;
    optimizationThreshold: number;
    getCell: (x: number, y: number) => PheromoneCell;
    cellIndexAt: (x: number, y: number) => number;
    addPheromone: (x: number, y: number, type: PheromoneType, amount: number, vx?: number, vy?: number, travelTicks?: number) => void;
    nearestFood: (x: number, y: number) => FoodSource | null;
    nestAt: (x: number, y: number) => Nest | null;
    getSharedFoodStorage: () => number;
    localDensity: (x: number, y: number) => number;
    takeFood: (source: FoodSource, amount: number) => number;
    consumeSharedFood: (x: number, y: number, amount: number) => number;
    deliverFood: (amount: number, nest: Nest) => void;
    random: () => number;
}

const TAU = Math.PI * 2;
const HUNGER_REFILL_COST = 1;
const FOOD_SMELL_RADIUS = 42;
const TRAIL_SIGNAL_STRONG_THRESHOLD = 0.75;

const clamp = (v: number, min: number, max: number): number => Math.max(min, Math.min(max, v));

const sqDist = (x1: number, y1: number, x2: number, y2: number): number => {
    const dx = x2 - x1;
    const dy = y2 - y1;
    return dx * dx + dy * dy;
};

export class Ant {
    x: number;
    y: number;
    heading: number;
    colonyId: number;

    health = 100;
    energy = 100;
    hunger = 0;
    carryingFood = false;
    state: AntState = "SEARCHING";

    private speed = 42;
    private turnRate = 5.0;
    private age = 0;
    private readonly size = 2;
    private loopPressure = 0;

    private readonly recentPath: Array<{ x: number; y: number }> = [];
    private readonly recentTrailVectors: Array<{ x: number; y: number }> = [];
    private readonly ownHomeTrailCells = new Set<number>();
    private readonly ownFoodTrailCells = new Set<number>();
    private readonly movementMemorySize = 14;
    private readonly trailTrendMemorySize = 10;
    private ticksFromBase = 0;
    private ticksFromFood = 0;

    constructor(x: number, y: number, colonyId: number) {
        this.x = x;
        this.y = y;
        this.colonyId = colonyId;
        this.heading = Math.random() * TAU;
    }

    get dead(): boolean {
        return this.health <= 0;
    }

    tick(ctx: AntTickContext): void {
        if (this.dead) return;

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

        if (this.dead) return;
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

        if (!this.carryingFood) this.state = hungry && colonyHasFood ? "RETURNING_HOME" : "SEARCHING";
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

        while (diff > Math.PI) diff -= TAU;
        while (diff < -Math.PI) diff += TAU;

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

    private chooseHeading(ctx: AntTickContext, hungry: boolean): number {
        const optimizedSteering = ctx.antCount > ctx.optimizationThreshold;
        const candidates = optimizedSteering ? 24 : 20;
        const sampleDistance = 15;
        const trend = this.averageTrailTrend();
        const trendMag = Math.hypot(trend.x, trend.y);
        const tx = trendMag > 1e-6 ? trend.x / trendMag : 0;
        const ty = trendMag > 1e-6 ? trend.y / trendMag : 0;
        const currentHx = Math.cos(this.heading);
        const currentHy = Math.sin(this.heading);
        const nearestFood = ctx.nearestFood(this.x, this.y);
        const foodDx = nearestFood ? nearestFood.x - this.x : 0;
        const foodDy = nearestFood ? nearestFood.y - this.y : 0;
        const foodDist = nearestFood ? Math.hypot(foodDx, foodDy) : Number.POSITIVE_INFINITY;
        const currentCell = ctx.getCell(this.x, this.y);
        const localTrailSignal =
            this.state === "SEARCHING" ? currentCell.food : currentCell.home;
        const currentTrailCost =
            this.state === "SEARCHING" ? currentCell.foodCost : currentCell.homeCost;
        const trailSignal = Math.max(localTrailSignal, trendMag);
        const trailConfidence = clamp(trailSignal / TRAIL_SIGNAL_STRONG_THRESHOLD, 0, 1);
        const explorationScale = optimizedSteering ? 0.45 : 1.1;
        const scoreNoiseScale = (1 - trailConfidence) * explorationScale + 0.16;

        let bestHeading = this.heading;
        let bestScore = Number.NEGATIVE_INFINITY;

        for (let i = 0; i < candidates; i++) {
            const offset = (i / candidates) * TAU;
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

            if (trendMag > 1e-6) {
                score += (hdx * tx + hdy * ty) * (optimizedSteering ? 5.2 : 3.2);
            }

            score += (hdx * currentHx + hdy * currentHy) * (optimizedSteering ? 1.9 : 0.9);

            if (this.state === "SEARCHING" && !optimizedSteering) {
                // Keep exploratory motion alive below optimization threshold.
                score += (ctx.random() - 0.5) * 1.6;
            }
            // Small stochasticity keeps alternate corridors discoverable.
            score += (ctx.random() - 0.5) * scoreNoiseScale;

            if (hungry) {
                score += 1.8 * Math.log(1 + cell.home);
                score += 0.9 * Math.log(1 + cell.food);
            }

            if (this.state === "SEARCHING" && nearestFood && foodDist <= FOOD_SMELL_RADIUS) {
                const invFoodDist = foodDist > 1e-6 ? 1 / foodDist : 1;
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
        const noiseScale = hasTrailSignal
            ? (optimizedSteering ? 0.014 : 0.03)
            : (optimizedSteering ? 0.028 : 0.07);
        return bestHeading + (ctx.random() - 0.5) * noiseScale;
    }

    private preferLowerTravelCost(currentCost: number, candidateCost: number, candidateStrength: number, gain: number): number {
        if (candidateStrength <= 0.03 || candidateCost <= 0) return 0;
        if (currentCost <= 0) {
            return gain / (1 + candidateCost * 0.1);
        }
        return (currentCost - candidateCost) * gain * 0.08;
    }

    private reverseTrailAlignment(
        headingX: number,
        headingY: number,
        trailX: number,
        trailY: number,
        trailStrength: number,
        gain: number
    ): number {
        const mag = Math.hypot(trailX, trailY);
        if (mag < 1e-6 || trailStrength <= 0) return 0;
        const tx = trailX / mag;
        const ty = trailY / mag;
        const alignment = headingX * tx + headingY * ty;
        return alignment * gain * Math.log(1 + trailStrength);
    }

    private targetTrailVector(cell: PheromoneCell): { x: number; y: number } {
        if (this.state === "SEARCHING") {
            return { x: -cell.foodVx, y: -cell.foodVy };
        }
        if (this.state === "CARRYING_FOOD" || this.state === "RETURNING_HOME") {
            return { x: -cell.homeVx, y: -cell.homeVy };
        }
        return { x: 0, y: 0 };
    }

    private pushTrailVector(x: number, y: number): void {
        this.recentTrailVectors.push({ x, y });
        if (this.recentTrailVectors.length > this.trailTrendMemorySize) {
            this.recentTrailVectors.shift();
        }
    }

    private averageTrailTrend(): { x: number; y: number } {
        if (this.recentTrailVectors.length === 0) return { x: 0, y: 0 };
        let sx = 0;
        let sy = 0;
        for (let i = 0; i < this.recentTrailVectors.length; i++) {
            sx += this.recentTrailVectors[i].x;
            sy += this.recentTrailVectors[i].y;
        }
        const n = this.recentTrailVectors.length;
        return { x: sx / n, y: sy / n };
    }

    private getHungryThreshold(ctx: AntTickContext): number {
        const longestAxis = Math.max(ctx.width, ctx.height);
        return longestAxis / this.speed;
    }

    draw(ctx: CanvasRenderingContext2D): void {
        if (this.dead) return;

        if (this.state === "SEARCHING") ctx.fillStyle = "#1f2937";
        else if (this.state === "CARRYING_FOOD") ctx.fillStyle = "#f97316";
        else ctx.fillStyle = "#0ea5e9";

        ctx.fillRect(this.x, this.y, this.size, this.size);
    }
}
