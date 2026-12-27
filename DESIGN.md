# Design rules

InferMizer helps a team lead decide which recurring tasks can move to a smaller model. The interface should feel like a careful audit: calm, exact and easy to check.

## Pages

- `index.html` explains the product and lets a visitor try the decision rule.
- `app.html` is the workspace: recommendations, evidence, savings and people.
- `compare.html` checks one pair of answers.
- `pairs.html` reads a file of stored answer pairs: speed, cost and word differences. Its views in `src/pairs.js` do not depend on the page.
- `setup.html` builds a gateway config from a form. It asks only for names of environment variables, never for a key. Its checks in `src/setup.js` repeat `gateway/config.js`, and a test fails when the two disagree.
- `live.html` shows a running gateway. It is the only page that uses the network, and its own security policy allows only requests to its own site.

Shared rules live in `src/theme.css`. Page rules live in a stylesheet per page. Shared helpers are in `src/ui.js` and every chart is in `src/charts.js`.

## Meaning of colour

- Purple (`--current`) is always the current, larger model or the money still spent.
- Green (`--saved`, `--ready`, `--mint`) is always the smaller model, a saving or a ready workload.
- Amber means promising, red means blocked. Colour never carries a meaning without text beside it.

## The one memorable element

Spend is drawn as a solid bar with the saving cut away from its end. The cut bar appears in the logo, the landing page and the workspace. Keep everything around it quiet.

## Type and shape

- One family, Instrument Sans. Headlines are bold with tight tracking (`.display`, `.title`). Figures use `.figure` and tabular numbers.
- Main panels have an ink outline. At most one panel per view is `.raised` on a hard shadow.
- Buttons sit on a hard shadow and move into it when pressed. One `.primary` button per view.
- No gradients, soft shadows, capitals-only labels, decorative icons or numbered labels on things that are not a sequence.

## Writing

Plain words, sentence case, active voice. Say what happened and what to do next. Label sample data as sample data. Never claim a saving without its evidence.

## Limits

- No build step and no dependencies. No network requests, except on `live.html`. The content security policy blocks inline scripts, inline styles and `style` attributes. Set `node.style` properties in scripts instead.
- Text from usage files is only inserted as text.
- Every page works at 360 px wide, with a keyboard, and with reduced motion.
