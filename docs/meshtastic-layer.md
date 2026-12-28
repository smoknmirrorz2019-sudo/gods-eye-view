# Meshtastic Mesh layer

A keyless layer for mapping a community [Meshtastic](https://meshtastic.org)
LoRa mesh: where the nodes are, what state they are in, and roughly which
ones can hear each other. It lives in the layer panel under
**Infrastructure → Meshtastic Mesh**.

The layer shows **nodes only**. It never reads or keeps owner names,
contacts, messages or anything that follows a person.

> **Privacy: never publish a home address.** Many Meshtastic nodes sit on
> someone's house. Before you share a mesh file, a screenshot or an endpoint,
> move home nodes to the nearest public place (a park, a corner, a library)
> or round their coordinates to about 500 m, and leave out owner names. A
> node position that pinpoints a home is personal data.

## Where the nodes come from

In order of preference:

1. **Your own file.** Press **Load file…** in the layer row and pick a
   `.json` / `.geojson` file, or drag a file whose name ends in `.mesh.json`,
   `.meshtastic.json` or `.mesh.geojson` onto the globe while the layer is on.
   (Other dropped files still go to the general UTILITIES ▸ Import.) Files
   are read in the browser and never uploaded. Up to 8 MB / 5,000 nodes.
2. **An endpoint you enter.** Press **Endpoint URL…** and paste the address
   of a Meshtastic MQTT-to-JSON bridge or a meshmap-style `nodes.json`. The
   layer polls it every 60 seconds while it is on. No endpoint is built in.
   The URL is remembered in this browser only (`localStorage`,
   `gev.meshtastic.endpoint`) and is never put in share links; submit an
   empty URL to stop polling. The page fetches it directly, so the endpoint
   must allow cross-origin reads (CORS) — a local bridge on your own network
   (`http://192.168.x.x:…/nodes.json`) is fine from `npm run dev`.
3. **The bundled sample.** Twelve **fictional** nodes at public parks,
   landmarks and street corners around Milwaukee's Near South Side, shown
   until you load something else, and again whenever you press **Sample**.
   The same data is in [`meshtastic-sample.mesh.json`](meshtastic-sample.mesh.json):
   copy it as a template for your own mesh.

### File format

Any of these shapes works:

- **GeoJSON** `FeatureCollection` of `Point` features (`[lon, lat]` or
  `[lon, lat, altitude]`), with properties:

  | property     | meaning                                                 |
  | ------------ | ------------------------------------------------------- |
  | `id`         | node id, e.g. `!a1b2c3d4` (required, or the feature id) |
  | `short_name` | label on the map (up to 16 characters)                  |
  | `long_name`  | optional longer name for the card                       |
  | `hardware`   | e.g. `RAK4631`, `HELTEC_V3`, `T_BEAM`, `STATION_G2`     |
  | `cluster`    | your own grouping, e.g. a neighbourhood                 |
  | `status`     | `planned`, `deployed`, `online` or `offline`            |
  | `altitude_m` | optional antenna height above the ground, metres        |
  | `snr`        | optional last SNR, dB                                   |
  | `last_seen`  | optional, ISO 8601 or epoch seconds/milliseconds        |

- A plain **array** of node objects, or `{ "nodes": [ ... ] }`, each with
  `lat`/`lon` (or `latitude`/`longitude`) plus the fields above
  (`shortName`, `hwModel`, `lastSeen` spellings are accepted too).
- A **meshmap-style object** keyed by node id, whose values carry
  `latitudeI`/`longitudeI` (degrees × 10⁷, as Meshtastic position packets
  do) or `latitude`/`longitude`, `shortName`, `longName`, `hwModel`,
  `altitude`, `snr`, `lastSeen`.

When `status` is missing, a node heard within the last two hours is
_online_, one heard earlier is _offline_, and one with no time is
_deployed_. Nodes at 0, 0 (no GPS fix) are skipped.

## What you see

- **Nodes**, coloured by status: online sage `#7fb69a`, deployed sky blue
  `#7cc4ec`, offline soft coral `#ef8f7d`, planned silver `#b8c2cc`, each with
  its short name as a label. A node with `altitude_m` floats at that height
  above the ground; others sit on it.
- **Hop links** between online and deployed nodes within the **LINK RANGE**
  (1, 3 — the default — 5 or 10 km), coloured by the weaker end's SNR: green
  at 5 dB or better, gold from −5 to 5 dB, coral below −5 dB, silver when
  unknown. These are _estimates from distance_, not measured routes; terrain
  and buildings decide real LoRa reach.
- **Coverage rings** (off by default): a translucent circle of 0.5, 1
  (default) or 2 km around every node — a planning aid, not a propagation
  model.
- **Click a node** for its card: status, node id, hardware, cluster, SNR,
  antenna height, last seen and position.
- **Fly to mesh** frames every loaded node.

Shared view links carry only whether the layer is on (token `04`); never
the file, the endpoint or the nodes.

## Look and theme

The layer adds no styles of its own: its row, chips, legend and card use the
app's standard panel and card components, so they follow whichever look the
app is set to. The node colours were chosen to stay readable on both light
and dark base maps.

## Code

- `src/layers/meshtastic/records.js`: parsing and normalizing nodes.
- `src/layers/meshtastic/model.js`: colours, links, bounds, card text.
- `src/layers/meshtastic/source.js`: the endpoint reader.
- `src/layers/meshtastic/sampleNodes.js`: the fictional sample.
- `src/layers/meshtastic/index.js`: the layer (draw sets, labels, card, row).
- `src/app/layers/meshtastic.js`: application wiring (file picker, URL
  prompt, drop, remembered endpoint).
- Tests: `src/layers/meshtastic/meshtastic.test.mjs`.

Meshtastic® is a registered trademark of Meshtastic LLC; this layer is a
community add-on and is not affiliated with or endorsed by the Meshtastic
project.
