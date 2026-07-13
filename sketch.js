// Protein Folding Game — embeddable panel library
// =============================================================
// Teaches protein folding to kids 6-10. A chain of simple parts settles into
// a shape, and that shape can do a job. The player is a DESIGNER, not a
// sculptor: they choose the parts and the order, and the water folds it.
//
// Division of labor: Matter.js owns the math (invisible physics sim), p5.js
// owns the pixels (reads each bead's position every frame and draws it).
//
// EMBEDDABLE PANELS (p5 instance mode)
// ------------------------------------
//     createProteinPanel(container, { level })
// Each call mounts a self-contained panel (own canvas + own Matter engine +
// own state) into the given element. Multiple panels coexist on one page.
//
// The game is five levels, built ONE AT A TIME (brief §8).
//   Level 1 (built): a chain exists. Beads snap into (possibly several) lines.
//   Level 2 (built): backbone HYDROGEN BONDS — a slider zips strands into sheets.
//   Level 3a (built): SIDE CHAINS. Each bead has a nub on its rim (alternating
//                     sides). Drag a colored side-chain TOKEN onto a bead to set
//                     its nub. Yellow = 'hater': WATER PUSHES IT INWARD, so the
//                     chain collapses compact with the yellows buried.
//   Levels 3b-5 (later): breakers, charges, sequence strip, cargo.

const { Engine, World, Bodies, Body, Constraint, Vector, Mouse, MouseConstraint } = Matter;

// ---------------------------------------------------------------------------
// THE TUNING DIALS — these control the entire FEEL of the game.
// The settle must be CALM, not jittery. If motion looks frantic: raise
// FRICTION_AIR and lower the force magnitudes.
// ---------------------------------------------------------------------------
const FRICTION_AIR       = 0.06;    // water viscosity / drag. HIGHER = calmer, heavier.
const BACKBONE_STIFFNESS = 0.35;    // peptide-bond springiness. Higher = more rigid.
const BACKBONE_LENGTH    = 30;      // rest spacing between linked beads (px).

// Level 2 — hydrogen bonds. THE HARDEST TUNING PROBLEM. A weak attraction
// between backbone units FAR apart in sequence but CLOSE in space; each bead
// bonds to its nearest eligible partner and springs to a set spacing so
// strands zip into sheets. Live strength from the panel slider.
const HB_MAX      = 0.00015;        // strongest the slider goes
const HB_RANGE    = 58;             // how close (px) before a bond forms
const HB_REST     = 30;             // preferred spacing between zipped strands
const MIN_SEQ_SEP = 3;              // partners must be >= this far apart in sequence

// Level 3a — the hydrophobic effect. WATER PUSHES 'hater' nubs INWARD (water is
// the actor, NOT hater-to-hater attraction): each hater is pushed toward its
// own molecule's center, burying the greasy nubs in a compact core.
const HYDRO_STRENGTH = 0.0006;      // how hard water squeezes haters inward

// Level 3c — ionic charges. Opposite charges attract, like charges repel, with
// a linear falloff to stay calm. Competes with the hydrophobic pull (no special
// code — running both at once IS the "forces compete" twist).
const CHARGE_STRENGTH = 0.0004;     // ionic pull/push strength
const CHARGE_RANGE    = 130;        // how far charges feel each other (px)

// Level 4 — puzzles. A win latches only after the goal holds for WIN_FRAMES
// straight frames (calm; failing just resets the timer, never blocks play).
const WIN_FRAMES = 90;

// Protector puzzle — a loose "goo" cluster that dissolves under turbulence
// unless a protein cages it.
const GOO_COUNT    = 6;        // how many goo particles
const GOO_R        = 9;        // goo particle radius
const GOO_COHESION = 0.0008;   // gentle pull holding the goo together
const GOO_TOGETHER = 80;       // win if every goo stays within this of the cluster centroid
const TURBULENCE   = 0.0022;   // default buffeting (the Turbulence slider overrides this)
const TURB_MAX     = 0.0060;   // top of the Turbulence slider
const TURB_RATE    = 0.008;    // how fast the turbulence changes direction (lower = smoother)

// ---------------------------------------------------------------------------
// Fixed geometry / feel
// ---------------------------------------------------------------------------
const BEAD_R    = 14;    // bead physics radius (drawn diameter 28px)
const NUB_R     = 7;     // side-chain nub radius, sits on the bead's rim
const TOKEN_R   = 11;    // draggable side-chain token radius
const SNAP_DIST = 42;    // how close two ends must be to click together
const BAR_W     = 160;   // width of the left task bar (wide enough for word labels)

// A bead is a backbone unit (neutral circle) + a side-chain nub (the color that
// carries its personality). Level 3 is where nubs become meaningful.
const PLAIN_FILL   = [205, 220, 240];
const PLAIN_STROKE = [120, 150, 185];
const STUB_COLOR = {
  plain:   [180, 198, 220], // Amino Acid (plain) — does nothing, blends with water
  hater:   [245, 205, 60],  // Hydrophobic Chain — YELLOW, water pushes it inward
  breaker: [150, 100, 60],  // Neutral chain — BROWN, refuses to hydrogen-bond (forces a turn)
  plus:    [70, 180, 110],  // Positive Ion — GREEN (drawn with a '+' glyph)
  minus:   [220, 70, 60],   // Negative ion — RED   (drawn with a '−' glyph)
};

// ===========================================================================
// FACTORY — one call = one independent, embeddable panel.
// ===========================================================================
function createProteinPanel(container, opts = {}) {
  const level  = opts.level  || 1;
  const puzzle = opts.puzzle || null;   // Level 4: 'protector' | 'catcher'
  // Default the width to the container so a panel fits whatever column it's
  // dropped into (e.g. an article). Layout derives from WIDTH/HEIGHT at build
  // time, so a per-mount width just works.
  const WIDTH  = opts.width  || Math.min(560, container.clientWidth || 560);
  const HEIGHT = opts.height || 620;

  container.style.position = 'relative';

  const sketch = (p) => {
    let engine, world, mouseConstraint;

    // MULTI-STRAND MODEL: every bead belongs to one strand (ordered array).
    // A loose bead is a strand of length 1. Snapping merges strand endpoints.
    let strands = [];
    let bonds = [];
    let walls = [];
    let tokens = [];      // draggable side-chain tokens floating in the water

    let hbStrength = 0;   // Level 2 slider (0 = off)
    let hbPairs = [];
    let turbStrength = TURBULENCE;   // Protector: live turbulence from its slider
    let sliderLabels = [];           // {y, text} labels drawn on the black bar

    let lastHeld = null;  // body under the mouse last frame (for drop detection)
    let btnY = 24;

    let running = true;   // play/pause — gates the simulation
    let pauseBtn = null;
    let goo = [];         // Protector puzzle: the cluster to keep together
    let puzzleWon = false;
    let winTimer = 0;
    let flowT = 0;        // noise time axis for turbulence

    const allBeads = () => strands.flat();
    const strandOf = (b) => strands.find(s => s.includes(b));
    const endpointsOf = (s) => s.length === 1 ? [s[0]] : [s[0], s[s.length - 1]];
    const isEndpoint = (b) => { const s = strandOf(b); return s && (b === s[0] || b === s[s.length - 1]); };

    // -----------------------------------------------------------------------
    p.setup = function () {
      const canvas = p.createCanvas(WIDTH, HEIGHT);
      canvas.parent(container);
      p.rectMode(p.CENTER);

      engine = Engine.create();
      world = engine.world;
      world.gravity.y = 0;

      buildWalls();

      const mouse = Mouse.create(canvas.elt);
      mouse.pixelRatio = p.pixelDensity();
      mouseConstraint = MouseConstraint.create(engine, {
        mouse,
        constraint: { stiffness: 0.7 },
      });
      World.add(world, mouseConstraint);

      buildLevel();
      buildTaskbar();
    };

    p.draw = function () {
      p.background(230, 240, 255);
      // Engine + input always run, so you can drag, snap, and drop tokens even
      // while paused. Pause only suspends the FORCES (folding/turbulence/flow)
      // and the win timer — a calm build/edit mode.
      Engine.update(engine);
      if (mouseConstraint.body) lastHeld = mouseConstraint.body;
      trySnap();
      if (running) { applyForces(); updatePuzzle(); }
      else hbPairs = [];                            // don't leave stale H-bond lines
      drawScene();
    };

    // Dropping a dragged token onto a bead paints that bead's nub.
    p.mouseReleased = function () {
      const tok = lastHeld;
      lastHeld = null;
      if (tok && tok.isToken) {
        const b = beadUnder(tok.position.x, tok.position.y, BEAD_R + TOKEN_R);
        if (b) { b.beadType = tok.tokenType; removeToken(tok); }
      }
    };

    // -----------------------------------------------------------------------
    // Forces
    // -----------------------------------------------------------------------
    function applyForces() {
      hbPairs = [];
      if (level >= 2 && hbStrength > 0) applyHydrogenBonds();
      if (level >= 3) { applyHydrophobic(); applyCharges(); }
      if (level === 4) applyPuzzleForces();
    }

    // Level 4 puzzle dynamics.
    function applyPuzzleForces() {
      if (puzzle === 'protector' && goo.length) {
        let cx = 0, cy = 0;
        for (const g of goo) { cx += g.position.x; cy += g.position.y; }
        cx /= goo.length; cy /= goo.length;

        flowT += TURB_RATE;
        for (let i = 0; i < goo.length; i++) {
          const g = goo[i];
          // Cohesion — gently pulls the goo toward its own centroid.
          const dir = Vector.sub({ x: cx, y: cy }, g.position);
          const d = Vector.magnitude(dir) || 1;
          Body.applyForce(g, g.position, Vector.mult(Vector.div(dir, d), GOO_COHESION * g.mass));
          // Turbulence — wandering buffet that tries to scatter it.
          const ang = p.noise(i * 10.7, flowT) * p.TWO_PI * 3;
          const t = turbStrength * g.mass;
          Body.applyForce(g, g.position, { x: Math.cos(ang) * t, y: Math.sin(ang) * t });
        }
      }
    }

    // Win check — latches once the goal has held for WIN_FRAMES straight frames.
    function updatePuzzle() {
      if (level !== 4) return;
      if (puzzle === 'protector' && goo.length) {
        let cx = 0, cy = 0;
        for (const g of goo) { cx += g.position.x; cy += g.position.y; }
        cx /= goo.length; cy /= goo.length;
        let maxD = 0;
        for (const g of goo) maxD = Math.max(maxD, p.dist(cx, cy, g.position.x, g.position.y));
        if (maxD < GOO_TOGETHER) { if (++winTimer >= WIN_FRAMES) puzzleWon = true; }
        else winTimer = 0;
      }
    }

    function applyHydrogenBonds() {
      const beads = allBeads();
      const info = new Map();
      strands.forEach(s => s.forEach((b, i) => info.set(b, { s, i })));

      for (const a of beads) {
        if (a.beadType === 'breaker') continue;   // a breaker refuses to hydrogen-bond
        let best = null, bestD = HB_RANGE;
        for (const b of beads) {
          if (a === b || b.beadType === 'breaker') continue;
          const ia = info.get(a), ib = info.get(b);
          if (ia.s === ib.s && Math.abs(ia.i - ib.i) < MIN_SEQ_SEP) continue;
          const d = p.dist(a.position.x, a.position.y, b.position.x, b.position.y);
          if (d < bestD) { bestD = d; best = b; }
        }
        if (!best) continue;
        const dir = Vector.sub(best.position, a.position);
        const d = Vector.magnitude(dir) || 1;
        Body.applyForce(a, a.position, Vector.mult(Vector.div(dir, d), hbStrength * (d - HB_REST)));
        if (a.id < best.id) hbPairs.push([a, best]);
      }
    }

    // Water pushes each hater toward its own molecule's center.
    function applyHydrophobic() {
      for (const s of strands) {
        if (s.length < 2) continue;
        let cx = 0, cy = 0;
        for (const b of s) { cx += b.position.x; cy += b.position.y; }
        cx /= s.length; cy /= s.length;
        for (const b of s) {
          if (b.beadType !== 'hater') continue;
          const dir = Vector.sub({ x: cx, y: cy }, b.position);
          const d = Vector.magnitude(dir) || 1;
          Body.applyForce(b, b.position, Vector.mult(Vector.div(dir, d), HYDRO_STRENGTH));
        }
      }
    }

    // Level 3c — ionic force between charged beads: opposites attract, likes
    // repel, with a linear falloff. Applied equal-and-opposite to both.
    function applyCharges() {
      const cs = allBeads().filter(b => b.beadType === 'plus' || b.beadType === 'minus');
      for (let i = 0; i < cs.length; i++) {
        for (let j = i + 1; j < cs.length; j++) {
          const a = cs[i], b = cs[j];
          const dir = Vector.sub(b.position, a.position);
          const d = Vector.magnitude(dir) || 1;
          if (d > CHARGE_RANGE) continue;
          const unit = Vector.div(dir, d);
          const sign = (a.beadType !== b.beadType) ? 1 : -1;  // opposite attract, like repel
          const f = Vector.mult(unit, CHARGE_STRENGTH * sign * (1 - d / CHARGE_RANGE));
          Body.applyForce(a, a.position, f);
          Body.applyForce(b, b.position, Vector.mult(f, -1));
        }
      }
    }

    // -----------------------------------------------------------------------
    // Level setup
    // -----------------------------------------------------------------------
    function buildLevel() {
      for (const b of allBeads()) World.remove(world, b);
      for (const c of bonds) World.remove(world, c);
      for (const t of tokens) World.remove(world, t);
      for (const g of goo) World.remove(world, g);
      strands = []; bonds = []; tokens = []; goo = [];
      puzzleWon = false; winTimer = 0;

      if (level === 1) {
        makeBead(BAR_W + (WIDTH - BAR_W) / 2, HEIGHT / 2);
      } else if (level === 2) {
        seedChain(serpentine(14, 5));
      } else if (level === 3) {
        seedChain(straight(12));
      } else if (level === 4) {
        buildPuzzle();   // scenery only — the player builds the protein
      }
    }

    // Level 4 — set up the puzzle's scenery (no protein is pre-added).
    function buildPuzzle() {
      if (puzzle === 'protector') {
        const cx = BAR_W + (WIDTH - BAR_W) / 2, cy = HEIGHT / 2;
        for (let i = 0; i < GOO_COUNT; i++) {
          const a = (i / GOO_COUNT) * p.TWO_PI;
          spawnGoo(cx + Math.cos(a) * 18, cy + Math.sin(a) * 18);
        }
      }
    }

    function spawnGoo(x, y) {
      const g = Bodies.circle(x, y, GOO_R, { frictionAir: 0.05 });
      g.isGoo = true;
      goo.push(g);
      World.add(world, g);
      return g;
    }

    // -----------------------------------------------------------------------
    // Cumulative task bar
    // -----------------------------------------------------------------------
    function buildTaskbar() {
      btnY = 24;
      sliderLabels = [];
      pauseBtn = addButton('⏸ Pause', togglePause);             // universal — play/pause
      addButton('Amino Acid', addParticle);                     // Level 1 (plain bead, color as is)
      if (level >= 2) {
        sliderLabels.push({ y: btnY, text: 'H-bond' });
        addSlider(0, 100, 0, 1, (v) => { hbStrength = (v / 100) * HB_MAX; });  // Level 2
      }
      if (level >= 3) {
        // Dispensers are color-coded to the chain they produce.
        addButton('Hydrophobic Chain', () => spawnToken('hater'),   STUB_COLOR.hater);   // 3a
        addButton('Neutral chain',     () => spawnToken('breaker'), STUB_COLOR.breaker); // 3b
        addButton('Positive Ion',      () => spawnToken('plus'),    STUB_COLOR.plus);    // 3c
        addButton('Negative ion',      () => spawnToken('minus'),   STUB_COLOR.minus);   // 3c
        addButton('Eraser', () => spawnToken('plain'));         // clear a nub back to plain
      }
      if (level === 4 && puzzle === 'protector') {
        sliderLabels.push({ y: btnY, text: 'Turbulence' });
        addSlider(0, 100, Math.round(TURBULENCE / TURB_MAX * 100), 1,
                  (v) => { turbStrength = (v / 100) * TURB_MAX; });
      }
      addButton('Reset', buildLevel);                           // universal
    }

    function addParticle() {
      makeBead(p.random(BAR_W + 40, WIDTH - 40), p.random(40, HEIGHT - 40));
    }

    function togglePause() {
      running = !running;
      if (pauseBtn) pauseBtn.html(running ? '⏸ Pause' : '▶ Play');
    }

    // -----------------------------------------------------------------------
    // Side-chain tokens — small sensor circles you drag onto beads.
    // -----------------------------------------------------------------------
    function spawnToken(type) {
      const t = Bodies.circle(
        p.random(BAR_W + 60, WIDTH - 60), p.random(70, HEIGHT - 70),
        TOKEN_R, { isSensor: true, frictionAir: 0.2 }   // sensor: glides over beads, no bumping
      );
      t.isToken = true;
      t.tokenType = type;
      tokens.push(t);
      World.add(world, t);
      return t;
    }

    function removeToken(t) {
      World.remove(world, t);
      const i = tokens.indexOf(t);
      if (i !== -1) tokens.splice(i, 1);
    }

    // -----------------------------------------------------------------------
    // Beads and peptide bonds
    // -----------------------------------------------------------------------
    function newBody(x, y) {
      const b = Bodies.circle(x, y, BEAD_R, { frictionAir: FRICTION_AIR });
      b.beadType = 'plain';
      World.add(world, b);
      return b;
    }

    function makeBead(x, y) {
      const b = newBody(x, y);
      strands.push([b]);
      return b;
    }

    function addPeptide(a, b) {
      const c = Constraint.create({
        bodyA: a, bodyB: b, length: BACKBONE_LENGTH, stiffness: BACKBONE_STIFFNESS,
      });
      bonds.push(c);
      World.add(world, c);
    }

    function seedChain(pts) {
      const made = pts.map(pt => newBody(pt.x, pt.y));
      strands.push(made);
      for (let i = 0; i < made.length - 1; i++) addPeptide(made[i], made[i + 1]);
    }

    function serpentine(n, perRow) {
      const pts = [];
      const rowGap = 46, colGap = BACKBONE_LENGTH;
      const rows = Math.ceil(n / perRow);
      const cx = BAR_W + (WIDTH - BAR_W) / 2;
      const y0 = HEIGHT / 2 - ((rows - 1) * rowGap) / 2;
      let idx = 0;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < perRow && idx < n; c++) {
          const col = (r % 2 === 0) ? c : (perRow - 1 - c);
          pts.push({ x: cx + (col - (perRow - 1) / 2) * colGap, y: y0 + r * rowGap });
          idx++;
        }
      }
      return pts;
    }

    function straight(n) {
      const pts = [];
      const cx = BAR_W + (WIDTH - BAR_W) / 2;
      const x0 = cx - ((n - 1) * BACKBONE_LENGTH) / 2;
      for (let i = 0; i < n; i++) pts.push({ x: x0 + i * BACKBONE_LENGTH, y: HEIGHT / 2 });
      return pts;
    }

    // -----------------------------------------------------------------------
    // Snapping (endpoint merge — supports many separate chains)
    // -----------------------------------------------------------------------
    function trySnap() {
      const held = mouseConstraint.body;
      if (!held || held.isToken || !isEndpoint(held)) return;
      const sH = strandOf(held);
      for (const s of strands) {
        if (s === sH) continue;
        for (const t of endpointsOf(s)) {
          if (near(held, t)) { mergeStrands(held, t); return; }
        }
      }
    }

    const near = (a, b) =>
      p.dist(a.position.x, a.position.y, b.position.x, b.position.y) < SNAP_DIST;

    function mergeStrands(held, t) {
      const origH = strandOf(held), origT = strandOf(t);
      if (origH === origT) return;
      let a = origH, b = origT;
      if (held === a[0]) a = a.slice().reverse();
      if (t === b[b.length - 1]) b = b.slice().reverse();
      const merged = a.concat(b);
      addPeptide(held, t);
      strands = strands.filter(s => s !== origH && s !== origT);
      strands.push(merged);
    }

    function beadUnder(x, y, reach) {
      return allBeads().find(b => p.dist(x, y, b.position.x, b.position.y) <= reach);
    }

    // -----------------------------------------------------------------------
    // Drawing
    // -----------------------------------------------------------------------
    function drawScene() {
      if (level === 4) drawPuzzle();   // goo/cargo under the protein

      // Hydrogen bonds (Level 2) — faint teal links.
      if (hbPairs.length) {
        p.stroke(60, 170, 160, 150);
        p.strokeWeight(2);
        for (const [a, b] of hbPairs) p.line(a.position.x, a.position.y, b.position.x, b.position.y);
      }

      // Peptide backbone.
      p.stroke(120, 150, 185);
      p.strokeWeight(5);
      for (const c of bonds) {
        p.line(c.bodyA.position.x, c.bodyA.position.y, c.bodyB.position.x, c.bodyB.position.y);
      }

      // Side-chain nubs (all levels), under the beads so they sit on the rim.
      drawNubs();

      // Beads (backbone units).
      for (const s of strands) {
        const looseStrand = s.length === 1;
        for (const b of s) {
          if (looseStrand) {
            p.stroke(PLAIN_STROKE[0], PLAIN_STROKE[1], PLAIN_STROKE[2]);
            p.strokeWeight(3);
            p.fill(255, 255, 255, 180);
          } else {
            p.noStroke();
            p.fill(PLAIN_FILL[0], PLAIN_FILL[1], PLAIN_FILL[2]);
          }
          p.circle(b.position.x, b.position.y, BEAD_R * 2);
        }
      }

      drawTokens();
      if (level === 4 && puzzleWon) drawWinTick();
      drawTaskbarPanel();
    }

    // Protector puzzle: draw the goo cluster (pink; green once protected).
    function drawPuzzle() {
      if (puzzle === 'protector' && goo.length) {
        p.noStroke();
        for (const g of goo) {
          if (puzzleWon) p.fill(95, 195, 130, 220); else p.fill(235, 120, 155, 220);
          p.circle(g.position.x, g.position.y, GOO_R * 2);
        }
      }
    }

    function drawWinTick() {
      p.noStroke();
      p.fill(60, 170, 100);
      p.textSize(44);
      p.textAlign(p.CENTER, p.CENTER);
      p.text('✓', BAR_W + (WIDTH - BAR_W) / 2, 46);
    }

    // A small nub on each bead's rim, on ALTERNATING sides along the strand
    // (real beta-strand geometry — recomputed each frame, so it stays correct
    // automatically as strands snap together). Its color is the personality.
    function drawNubs() {
      for (const s of strands) {
        for (let i = 0; i < s.length; i++) {
          const b = s[i];
          const tan = tangentAt(s, i);
          const perp = { x: -tan.y, y: tan.x };
          const side = (i % 2 === 0) ? 1 : -1;
          const nx = b.position.x + perp.x * side * BEAD_R;
          const ny = b.position.y + perp.y * side * BEAD_R;
          const col = STUB_COLOR[b.beadType] || STUB_COLOR.plain;
          p.noStroke();
          p.fill(col[0], col[1], col[2]);
          p.circle(nx, ny, NUB_R * 2);
          drawGlyph(b.beadType, nx, ny);   // '+'/'−' on charges
        }
      }
    }

    // The white +/− symbol on a charged side chain (nothing for other types).
    function drawGlyph(type, x, y) {
      const ch = type === 'plus' ? '+' : type === 'minus' ? '−' : '';
      if (!ch) return;
      p.noStroke();
      p.fill(255);
      p.textSize(13);
      p.textAlign(p.CENTER, p.CENTER);
      p.text(ch, x, y);
    }

    function tangentAt(s, i) {
      let a, b;
      if (s.length === 1) return { x: 1, y: 0 };
      if (i === 0) { a = s[0].position; b = s[1].position; }
      else if (i === s.length - 1) { a = s[i - 1].position; b = s[i].position; }
      else { a = s[i - 1].position; b = s[i + 1].position; }
      const d = Vector.sub(b, a);
      const m = Vector.magnitude(d) || 1;
      return { x: d.x / m, y: d.y / m };
    }

    // Draggable side-chain tokens floating in the water.
    function drawTokens() {
      for (const t of tokens) {
        const x = t.position.x, y = t.position.y;
        if (t.tokenType === 'plain') {
          // Eraser token — white with a gray ×.
          p.stroke(150, 160, 175);
          p.strokeWeight(2);
          p.fill(255);
          p.circle(x, y, TOKEN_R * 2);
          p.noStroke();
          p.fill(120, 130, 145);
          p.textSize(15);
          p.textAlign(p.CENTER, p.CENTER);
          p.text('×', x, y - 1);
        } else {
          const col = STUB_COLOR[t.tokenType] || STUB_COLOR.plain;
          p.stroke(255);
          p.strokeWeight(2);
          p.fill(col[0], col[1], col[2]);
          p.circle(x, y, TOKEN_R * 2);
          drawGlyph(t.tokenType, x, y);
        }
      }
    }

    function drawTaskbarPanel() {
      p.noStroke();
      p.fill(0);
      p.rectMode(p.CORNER);
      p.rect(0, 0, BAR_W, HEIGHT);
      p.rectMode(p.CENTER);

      p.fill(255);
      p.noStroke();
      p.textSize(11);
      p.textAlign(p.LEFT, p.BOTTOM);
      for (const lab of sliderLabels) p.text(lab.text, 18, lab.y - 3);
    }

    // -----------------------------------------------------------------------
    // DOM controls, absolutely positioned inside this panel's task bar.
    // -----------------------------------------------------------------------
    function addButton(label, onClick, bg) {
      const b = p.createButton(label);
      b.parent(container);
      styleAbsolute(b, btnY);
      b.style('font-size', '13px');
      b.style('padding', '9px 6px');
      b.style('width', BAR_W - 28 + 'px');
      b.style('border', 'none');
      b.style('border-radius', '10px');
      const c = bg || [51, 51, 51];
      const lum = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];   // pick readable text color
      b.style('background', `rgb(${c[0]},${c[1]},${c[2]})`);
      b.style('color', lum > 150 ? '#222' : '#fff');
      b.style('cursor', 'pointer');
      b.mousePressed(onClick);
      btnY += 50;
      return b;
    }

    function addSlider(min, max, val, step, onInput) {
      const s = p.createSlider(min, max, val, step);
      s.parent(container);
      styleAbsolute(s, btnY + 14);
      s.style('width', BAR_W - 28 + 'px');
      s.input(() => onInput(s.value()));
      btnY += 50;
      return s;
    }

    function styleAbsolute(el, y) {
      el.elt.style.position = 'absolute';
      el.elt.style.left = '16px';
      el.elt.style.top = y + 'px';
    }

    function buildWalls() {
      const T = 120, o = { isStatic: true };
      walls = [
        Bodies.rectangle(WIDTH / 2, -T / 2, WIDTH, T, o),                 // top
        Bodies.rectangle(WIDTH / 2, HEIGHT + T / 2, WIDTH, T, o),         // bottom
        Bodies.rectangle(BAR_W - T / 2, HEIGHT / 2, T, HEIGHT, o),        // left — at the task-bar edge
        Bodies.rectangle(WIDTH + T / 2, HEIGHT / 2, T, HEIGHT, o),        // right
      ];
      World.add(world, walls);
    }
  };

  return new p5(sketch, container);
}
