# How Proteins Fold — interactive explainer

An interactive essay teaching protein folding, built with [p5.js](https://p5js.org) (drawing)
and [Matter.js](https://brm.io/matter-js/) (physics). No build step — everything loads from a
CDN.

## Files
- `index.html` — the article. **Write your prose in the `<p>` elements** (look for the
  `✍️ write your text here` markers); the interactive panels sit between the paragraphs.
- `sketch.js` — the panel engine. Exposes `createProteinPanel(container, { level, puzzle })`;
  each call mounts an independent panel into a `<div>`.

## Run it locally
Just open `index.html` in a browser (double-click it). No server or install needed.

## Add or move a panel
In `index.html`, drop a container where you want it and mount it:

```html
<div id="my-panel" class="panel"></div>
```
```js
createProteinPanel(document.getElementById('my-panel'), { level: 2 });
// level: 1–4.  For level 4 add e.g. { level: 4, puzzle: 'protector' }
```
Panels auto-fit the width of the column they're placed in.

## Publish on GitHub Pages
1. Put these files in a GitHub repo (root of the default branch).
2. Repo **Settings → Pages → Source: Deploy from a branch → Branch: `main` / `/root`**.
3. Wait a minute, then open `https://<your-username>.github.io/<repo-name>/`.
4. To update: edit `index.html`, commit, and push — Pages redeploys automatically.
