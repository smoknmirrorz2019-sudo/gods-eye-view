- Add a Meshtastic Mesh layer (Infrastructure) for community LoRa nodes. It
  shows a file you load (Load file… or drop a `*.mesh.json`), an MQTT-to-JSON
  or meshmap-style endpoint you enter (polled every 60 s; none is built in),
  or a bundled sample of twelve fictional Milwaukee nodes. Nodes are coloured
  by status (online, deployed, offline, planned) with labels and a card;
  estimated hop links join online and deployed nodes within a chosen range,
  coloured by SNR; coverage rings and Fly to mesh are one chip away. Nodes
  only, no person tracking; see `docs/meshtastic-layer.md`
  (smoknmirrorz2019-sudo, #0 — rename to the pull request number).
