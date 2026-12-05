# homebridge-dm3-volume

Shows the Yamaha DM3's stereo fader in HomeKit as a **fan**, by talking to the
[dm3-controller](https://github.com/chronarion/dm3-controller) volume HTTP API
on the volume-controller Pi. It never talks to the mixer directly, so the
controller stays the single authority (safety limit, mute, knob, touch screen).

| HomeKit | Mixer |
|---|---|
| Fan **on / off** | unmute / mute (mute saves the level; unmute restores it) |
| Fan **speed 0-100%** | 0 up to the controller's **safety limit** (today −9.99 dB, 69.2% of the controller's arc) |
| Speed dragged to 0 | mute |
| "No Response" | controller unreachable, or the mixer is offline |

Speed follows the same perceptual scale as the controller's on-screen arc, so
fan 50% is half-way up the *safe* part of that arc (≈ −42 dB), not half the dB.
The plugin can never request a level above the safety limit. If the fader is
above it anyway (raised at the desk, or while the controller is unlocked), the
fan shows 100% and the plugin logs a warning; it does not pull the level down.

Startup and polling only read. The fader is written only when HomeKit asks for
a change, and never in read-only mode.

## Config

```json
{
  "platform": "DM3Volume",
  "name": "Volume",
  "host": "192.168.1.50",
  "port": 8787,
  "pollInterval": 5,
  "readOnly": false
}
```

| Key | Default | |
|---|---|---|
| `host` | (required) | dm3-controller address |
| `port` | `8787` | volume API port |
| `pollInterval` | `5` | seconds between reads (picks up knob / desk changes) |
| `maxPercent` | none | cap fan 100% lower than the safety limit (controller %, can't raise it) |
| `readOnly` | `false` | mirror only; HomeKit changes are ignored and the tile snaps back |

Requires the dm3-controller API that reports `safety_limit_percent`
(dm3-controller after 2026-12-05). Without it the plugin refuses all writes.

## Install

No npm release. From the Homebridge terminal, install a pinned commit from GitHub:

```bash
cd /volume1/homebridge   # your Homebridge storage dir
npm install --save --omit=dev https://github.com/chronarion/homebridge-dm3-volume/archive/<commit>.tar.gz
```

Then add the platform config above and restart Homebridge.

## Test

```bash
npm test     # mapping unit tests: no fan value can exceed the safety limit
```
