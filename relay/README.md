# Relay

Some sites, Neocities for example, don't let other web apps read their files. A relay of your own fetches them for the app. It is optional: everything hosted on cyoa.cafe works without it. The free plan of Cloudflare Workers is enough.

## Setting it up

1. In the app, open Settings, then **Relay for blocked sites**, and copy your key.
2. Tap the button below, or the one in the app. It puts a copy of this folder in your GitHub account and runs it on your Cloudflare account. Paste your key where it asks for `KEY`.

   [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ArcturusForge/icyoa-library/tree/main/relay)

3. Paste the address of your relay, `https://icyoa-relay.<name>.workers.dev`, in the app.

## By hand

Create a Worker at https://dash.cloudflare.com, replace its code with [worker.js](worker.js), and add two variables: `KEY`, the key from the app, and `APP`, the address of the app without a path, such as `https://arcturusforge.github.io`.

The relay only reads, only answers with the right key, and refuses private addresses.
