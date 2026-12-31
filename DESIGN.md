# Design rules

InferMizer helps a team lead decide which recurring tasks can move to a smaller model. The interface should feel like a careful audit: calm, exact and easy to check.

## Pages

- `index.html` explains the product and lets a visitor try the decision rule.
- `start.html` leads a new person to one decision in four steps, without a judge or a gateway. Its logic in `src/start.js` does not depend on the page.
- `app.html` is the workspace: recommendations, evidence, savings and people.
- `compare.html` checks one pair of answers.
- `pairs.html` reads a file of stored answer pairs: speed, cost and word differences. Its views in `src/pairs.js` do not depend on the page.
- `setup.html` builds a gateway config from a form. It asks only for names of environment variables, never for a key. Its checks in `src/setup.js` repeat `gateway/config.js`, and a test fails when the two disagree.
- `codes.html` replaces the names of people in a usage CSV by codes. No other page links to it yet. Its own security policy forbids every connection, and a test looks for calls that could send something. Its logic in `src/codes.js` makes the same codes as `server/store.js`.
- `live.html` shows a running gateway. It is the only page that uses the network, and its own security policy allows only requests to its own site.

The team server adds `server/web/team.html` and `server/web/join.html`. They use the same rules and are not part of the public site.

Shared rules live in `src/theme.css`. Page rules live in a stylesheet per page. Shared helpers are in `src/ui.js` and every chart is in `src/charts.js`.

## Meaning of colour

- Mulberry (`--current`) is always the current, larger model or the money still spent.
- Sky blue (`--saved`, `--ready`, `--lit`) is always the smaller model, a saving or a ready workload.
- Amber means promising, red means blocked. Colour never carries a meaning without text beside it.
- Everything else is quiet: a cool, almost white ground, white panels and dark plum ink. There is no green.

## The one memorable element

Spend is drawn as a solid bar with the saving cut away on a slant. The cut appears in the logo (`assets/icon.svg`, or `assets/mark.svg` on a dark surface), the main button, the landing page and the workspace. In the hero and at the end of the landing page it is a cut in fluted glass that lets light through (`src/glass.js`). The light follows the evidence: it opens only for a task that is ready.

## Type and shape

- One family, Mona Sans, because it has a width axis. Wide letters stand for the big model and narrow ones for the small model: in the headline, the steps, the list of tools and the name at the end. In the workspace the width stays normal.
- Headlines have a medium weight (`.title`). Figures use `.figure`. Do not use tabular numbers: this font draws them like code.
- Panels have a hairline border. At most one panel per view is `.raised`, with a soft shadow.
- One `.primary` button per view. It carries a sliver of light that widens on hover.
- Dusk light belongs to dark surfaces only (`.dark`, the hero and the end). No other gradients, except on the cut bar. No capitals-only labels, and no numbers on things that are not a sequence.
- Icons are used in the workspace navigation (`assets/nav.svg`) and inside form fields.
- Never leave a part of a form field to the browser. Arrows, spinners, ticks, sliders and opening triangles are drawn once in `src/theme.css`. A page may set only `--tick` or `--bar` for another colour.

## Motion

- The bar on the landing page holds only the name and one button. It starts inside the hero and shrinks to a capsule after the first scroll.
- The landing page uses GSAP with ScrollTrigger, and Lenis for smooth scrolling. Both are files in `assets/`, with their licences in `assets/LICENSES.txt`. Workspace pages do not load them.
- `src/scene.js` draws one scene for the four steps: the same 240 requests become a task, a checked sample, the evidence curve and the spend bar. Its numbers come from the engine.
- Motion must explain something or answer a person. No fade on every section.
- With "reduce motion", every state appears at once and scrolling stays normal. Without WebGL, the hero keeps its colours.

## Writing

Plain words, sentence case, active voice. Say what happened and what to do next. Label sample data as sample data. Never claim a saving without its evidence.

## Limits

- No build step, and nothing to install. The three library files on the landing page are the only third-party scripts. No network requests, except on `live.html`. The content security policy blocks inline scripts, inline styles and `style` attributes. Set `node.style` properties in scripts instead.
- Text from usage files is only inserted as text.
- Every page works at 360 px wide, with a keyboard, and with reduced motion.
