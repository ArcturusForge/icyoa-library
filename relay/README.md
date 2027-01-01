# Relay

Some sites, Neocities for example, don't let other web apps read their files. A relay of your own fetches them for the app. It is optional: everything hosted on cyoa.cafe works without it. The free plan of Cloudflare Workers is enough.

1. Make an account at https://dash.cloudflare.com and create a Worker.
2. Replace its code with [worker.js](worker.js) and deploy it.
3. In the settings of the Worker, add two variables:
   - `KEY`: a long random text. Keep it to yourself, because anyone who has it can use your relay.
   - `APP`: the address of the app without a path, such as `https://arcturusforge.github.io`.
4. In the app, open Settings, then Relay for blocked sites, and enter `https://<name>.workers.dev/?key=<KEY>`.

The relay only reads, only answers with the right key, and refuses private addresses.
