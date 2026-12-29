# Capacity board

One page that shows, per role, how much work the client contracts ask for against what the team can deliver in a month. It says when to hire and how many more clients fit.

The data in this repo is made up. Do not commit real client names, contract sizes or team numbers.

## Run it

```bash
python3 build.py
open index.html
```

No dependencies and no framework. `build.py` puts the three files in `src/` into one self-contained `index.html`. Edit the files in `src/`, never `index.html`.

| File | What it is |
|---|---|
| `src/app.js` | Calculations, rendering, editing, ClickUp refresh, saving |
| `src/app.css` | Styles |
| `src/state.json` | The data: clients, people, roles, thresholds |
| `build.py` | Builds `index.html` |

## The calculation

`load = demand / supply`, per role and month.

- **Demand**: each active client's videos that month x the quantity of that role per video (`client.per[roleId]`, default 1). Roles with `basis: "client"` count clients instead of videos.
- **Supply**: each person's `perMonth` x availability, less the absence buffer (`settings.buffer`). Open seats count as zero. People count from their start date.
- **Lights**: `settings.warn` (80%) means start closing candidates, `settings.crit` (90%) means hire now, over 100% means oversold.
- **Weekly view**: work lands around the client's recording date using the role's `offset` and `spread` in weeks. With no date it is spread over the month.

## What needs replacing outside Claude

The board was built as a Claude artifact. Two features use `window.claude`, which does not exist on a normal website. Everything else works in any browser, with unsaved edits kept in `localStorage`.

1. **Save for the team.** Today the page republishes itself with the new data inside (`buildDoc()` and the `artifactNs.publish` call in `app.js`). Replace it with an API that loads and stores the state JSON. Use `state.rev` to reject a save made on top of an older version. Add login: the real data is private.
2. **Refresh from ClickUp.** `sync()` in `app.js` calls the ClickUp connector through Claude (`mcpNs.callTool`). Replace it with a server endpoint that calls the ClickUp API. Keep the API key on the server, never in the page. It only reads.

`sync()` needs the ids in `state.cu`, which are placeholders here: the edit, script and thumbnail lists, the "Actual Delivery Date" and "Recording date" fields, and the client space. Each person also needs their ClickUp user id in `person.cu`, and each client their Production list id in `client.cu.list`.

If you move off the self-publishing approach, `buildDoc()` can be deleted. While it exists, its page template must match `build.py`.
