# ICYOA Library

Find interactive CYOAs, keep them offline, and save every build. It is a web app for the Home Screen, so it needs no App Store.

## Install

Open https://arcturusforge.github.io/icyoa-library/ and then

- **iPhone or iPad** (iOS 16.4 or later): in Safari, tap Share, then Add to Home Screen. Open it from there before adding anything, because the app has its own library, separate from Safari.
- **Android or computer**: choose Install app in the menu of the browser.

## What it does

- Searches [cyoa.cafe](https://cyoa.cafe) and the community's [Interactive CYOA index](https://docs.google.com/spreadsheets/d/1jxBbWB08myhD8YXePPifsWQG3JH2qZtBs9Y5yYcqE7g), which is mostly Neocities, with filters for tags, length, type and rating. It also works offline.
- Downloads ICYOAs with their pictures, continues after an interruption, and finds updates.
- Plays them offline. Picks save by themselves, with undo and as many named builds as you like.
- Shows ICYOAs in a font of your choice, such as OpenDyslexic (by Abbie Gonzalez, [SIL Open Font License](fonts/OpenDyslexic-OFL.txt)) or your own font files.
- Keeps saved builds with their picks, descriptions and pictures (tap a pick to see it in full), even after the ICYOA is deleted, and saves them as a picture or text.
- Sorts the library into categories, which can be hidden, and changes many ICYOAs at once.
- Opens `project.json` files, zips and image CYOAs from your device.
- Backs everything up into one file.

## Limits

- Only ICYOAs made with Interactive CYOA Creator, ICC Plus or something compatible can be downloaded. Custom made ones open online.
- Neocities doesn't let apps download from it. For most of those ICYOAs the app gets a [saved copy](https://archive.org/details/CYOAZipArchive) from the Internet Archive, which can be older than the one online. For the rest, the app helps you hand over the file yourself, by copy and paste with an Apple shortcut or as a saved file, or you set up a [relay](relay/README.md) once and they download like all others.
- Music from YouTube and fonts from Google need a connection.

Everything is saved on the device. Nothing is sent anywhere, apart from requests for the catalogue and for what you open.

## Development

There is no build step. Serve the folder with any web server. After every change run `node tools/stamp.mjs`, or the app won't notice the new version.

## Credits

The player is the viewer of [ICC Plus 2](https://github.com/wahaha303/ICCPlus) by wahaha303, based on the Interactive CYOA Creator by MeanDelay. The catalogue is made by cyoa.cafe and the editors of the Interactive CYOA index. The list of saved copies comes from [CYOA Manager](https://github.com/alexncode/CYOA-Manager). This app isn't connected to them, and the ICYOAs belong to their authors.
