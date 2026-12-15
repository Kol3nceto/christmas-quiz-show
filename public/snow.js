(() => {
  const canvas = document.querySelector('[data-snow]');
  if (!(canvas instanceof HTMLCanvasElement)) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let flakes = [];
  let raf = 0;
  let last = 0;

  function makeFlake(random = true) {
    const depth = Math.random();
    return {
      x: Math.random() * width,
      y: random ? Math.random() * height : -20,
      r: depth * 2.8 + 0.7,
      speed: depth * 28 + 8,
      drift: (Math.random() - 0.5) * 22,
      phase: Math.random() * Math.PI * 2,
      alpha: depth * 0.5 + 0.18
    };
  }

  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(height * dpr));
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const target = Math.min(110, Math.max(28, Math.round((width * height) / 16000)));
    if (flakes.length > target) flakes.length = target;
    while (flakes.length < target) flakes.push(makeFlake());
  }

  function draw(time) {
    const dt = Math.min(50, time - last) / 1000;
    last = time;
    ctx.clearRect(0, 0, width, height);
    for (const flake of flakes) {
      flake.phase += dt * 0.35;
      flake.y += flake.speed * dt;
      flake.x += Math.sin(flake.phase) * flake.drift * dt;
      if (flake.y > height + 8) {
        flake.y = -8;
        flake.x = Math.random() * width;
      }
      if (flake.x < -10) flake.x = width + 10;
      if (flake.x > width + 10) flake.x = -10;
      ctx.beginPath();
      ctx.fillStyle = `rgba(224, 240, 255, ${flake.alpha})`;
      ctx.arc(flake.x, flake.y, flake.r, 0, Math.PI * 2);
      ctx.fill();
    }
    raf = requestAnimationFrame(draw);
  }

  function start() {
    cancelAnimationFrame(raf);
    last = performance.now();
    raf = requestAnimationFrame(draw);
  }

  resize();
  window.addEventListener('resize', resize, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancelAnimationFrame(raf);
    else start();
  });
  if (!reduceMotion) start();
  else {
    ctx.clearRect(0, 0, width, height);
    for (const flake of flakes) {
      ctx.beginPath();
      ctx.fillStyle = `rgba(224, 240, 255, ${flake.alpha})`;
      ctx.arc(flake.x, flake.y, flake.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
})();
