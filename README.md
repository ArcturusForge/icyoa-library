# ICYOA Library

Find interactive CYOAs, keep them offline, and save every build. It is a web app for the Home Screen, so it needs no App Store.

## Install

Open https://arcturusforge.github.io/icyoa-library/ and then

- **iPhone or iPad** (iOS 16.4 or later): in Safari, tap Share, then Add to Home Screen. Open it from there before adding anything, because the app has its own library, separate from Safari.
- **Android or computer**: choose Install app in the menu of the browser.

## What it does

- Searches the catalogue of [cyoa.cafe](https://cyoa.cafe) with filters for tags, length, type and rating. It also works offline.
- Downloads ICYOAs with their pictures, continues after an interruption, and finds updates.
- Plays them offline. Picks save by themselves, with undo and as many named builds as you like.
- Opens `project.json` files, zips and image CYOAs from your device.
- Backs everything up into one file.

## Limits

- Only ICYOAs made with Interactive CYOA Creator, ICC Plus or something compatible can be downloaded. Custom made ones open online.
- Some sites, such as Neocities, don't let apps download from them. Bring the file in yourself, or set up a [relay](relay/README.md).
- Music from YouTube and fonts from Google need a connection.

Everything is saved on the device. Nothing is sent anywhere, apart from requests for the catalogue and for what you open.

## Development

There is no build step. Serve the folder with any web server. After every change run `node tools/stamp.mjs`, or the app won't notice the new version.

## Credits

The player is the viewer of [ICC Plus 2](https://github.com/wahaha303/ICCPlus) by wahaha303, based on the Interactive CYOA Creator by MeanDelay. The catalogue is made by cyoa.cafe. This app isn't connected to them, and the ICYOAs belong to their authors.
