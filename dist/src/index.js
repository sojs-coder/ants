// src/Ant.ts
class Ant {
  heading = Math.random() * 2 * Math.PI;
  x;
  y;
  lastUpdate = 0;
  #width = 3;
  #color = "black";
  constructor(x, y) {
    this.x = x;
    this.y = y;
  }
  tick() {
    const now = Date.now();
    if (this.lastUpdate) {
      const delta = now - this.lastUpdate;
      const xinc = Math.cos(this.heading);
      const yinc = Math.sin(this.heading);
      this.x += xinc * delta;
      this.y += yinc * delta;
    }
    this.lastUpdate = now;
  }
  draw(ctx) {
    ctx.fillStyle = this.#color;
    ctx.fillRect(this.x, this.y, this.#width, this.#width);
  }
}

// src/index.ts
var canvas = document.getElementById("canvas");
var ctx = canvas?.getContext("2d");
document.write("test");
var WIDTH = window.innerWidth;
var HEIGHT = window.innerHeight;
var ANT_COUNT = 500;
var ants = [];
function spawnAnts(n) {
  for (var i = 0;i < n; i++) {
    ants.push(new Ant(Math.random() * WIDTH, Math.random() * HEIGHT));
  }
}
function draw() {
  clear();
  drawFood();
  drawAnts();
  requestAnimationFrame(draw);
}
function clear() {
  ctx?.clearRect(0, 0, WIDTH, HEIGHT);
}
function drawFood() {
  return;
}
function drawAnts() {
  if (!ctx)
    return;
  ants.forEach((ant) => {
    ant.tick();
    ant.draw(ctx);
  });
}
function resize() {
  WIDTH = window.innerWidth;
  HEIGHT = window.innerHeight;
  if (!canvas)
    return;
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
}
window.addEventListener("resize", resize);
window.addEventListener("load", () => {
  spawnAnts(ANT_COUNT);
  requestAnimationFrame(draw);
});
