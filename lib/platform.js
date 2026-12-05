'use strict';

const { VolumeApiClient } = require('./client');
const { topPercent, fanFromPercent, percentFromFan } = require('./mapping');
const pkg = require('../package.json');

const PLUGIN_NAME = 'homebridge-dm3-volume';
const PLATFORM_NAME = 'DM3Volume';

const SPEED_DEBOUNCE_MS = 300;     // collapse a slider drag into one write
const MUTE_SETTLE_MS = 400;        // controller applies mute on its next loop tick
const REMIND_EVERY_MS = 10 * 60 * 1000;
const EXPECT_TOLERANCE = 0.6;      // controller percent is rounded to 0.1

function fmtDb(levelDb) {
  return typeof levelDb === 'number' ? `${(levelDb / 100).toFixed(2)} dB` : '? dB';
}

/**
 * One Fanv2 accessory mirroring the DM3 stereo fader through dm3-controller:
 *   Active          <-> not muted / muted   (mute saves + restores the level)
 *   RotationSpeed   <-> level, 0-100% of the controller's SAFE range
 *
 * Startup and polling are read-only (GET /volume). Writes happen only in
 * response to HomeKit, never above the safety limit, and not at all when
 * readOnly is set.
 */
class DM3VolumePlatform {
  constructor(log, config, api) {
    this.log = log;
    this.api = api;
    this.hap = api.hap;
    const cfg = config || {};
    this.name = cfg.name || 'Volume';
    this.host = cfg.host;
    this.port = Number(cfg.port) || 8787;
    this.pollMs = Math.max(1, Number(cfg.pollInterval) || 5) * 1000;
    this.readOnly = cfg.readOnly === true;
    this.maxPercent = typeof cfg.maxPercent === 'number' ? cfg.maxPercent : undefined;

    this.cachedAccessories = [];
    this.state = {
      reachable: null, connected: null, muted: false, percent: null,
      levelDb: null, top: null, limitDb: null, premutePercent: null, unlocked: false,
    };
    this.expect = null;          // last fan value we set, to avoid slider bounce from rounding
    this.writeChain = Promise.resolve();
    this.pollTimer = null;
    this.pollDue = 0;
    this.polling = false;
    this.repoll = false;
    this.stopped = false;
    this.lastUnreachableLog = 0;
    this.warnedAbove = false;

    if (!this.host) {
      this.log.error('"host" is required (the dm3-controller address, e.g. 192.168.1.50). Not starting.');
      return;
    }
    this.client = new VolumeApiClient(this.host, this.port);

    api.on('didFinishLaunching', () => this._setup());
    api.on('shutdown', () => {
      this.stopped = true;
      clearTimeout(this.pollTimer);
      clearTimeout(this.debounceTimer);
    });
  }

  configureAccessory(accessory) {
    this.cachedAccessories.push(accessory);
  }

  // ---------------------------------------------------------------- setup

  _setup() {
    const { Service: S, Characteristic: C, uuid } = this.hap;
    const id = uuid.generate(`${PLUGIN_NAME}:${this.host}:${this.port}`);

    const stale = this.cachedAccessories.filter((a) => a.UUID !== id);
    if (stale.length) {
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, stale);
    }
    let acc = this.cachedAccessories.find((a) => a.UUID === id);
    if (!acc) {
      acc = new this.api.platformAccessory(this.name, id);
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [acc]);
    }
    this.accessory = acc;

    acc.getService(S.AccessoryInformation)
      .setCharacteristic(C.Manufacturer, 'Yamaha')
      .setCharacteristic(C.Model, 'DM3 stereo fader via dm3-controller')
      .setCharacteristic(C.SerialNumber, `${this.host}:${this.port}`)
      .setCharacteristic(C.FirmwareRevision, pkg.version);

    this.fan = acc.getService(S.Fanv2) || acc.addService(S.Fanv2, this.name);
    this.fan.setCharacteristic(C.Name, this.name);
    this.fan.getCharacteristic(C.Active)
      .onGet(() => this._getActive())
      .onSet((v) => this._setActive(v));
    this.fan.getCharacteristic(C.RotationSpeed)
      .setProps({ minValue: 0, maxValue: 100, minStep: 1 })
      .onGet(() => this._getSpeed())
      .onSet((v) => this._setSpeed(v));

    this.log.info(`"${this.name}" fan -> http://${this.host}:${this.port}, poll ${this.pollMs / 1000}s`
      + (this.readOnly ? ', READ-ONLY (HomeKit changes are ignored)' : ''));
    this._poll();
  }

  // --------------------------------------------------------------- polling

  _schedule(ms) {
    const due = Date.now() + ms;
    if (this.pollTimer && this.pollDue <= due) {
      return;
    }
    clearTimeout(this.pollTimer);
    this.pollDue = due;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      this._poll();
    }, ms);
  }

  async _poll() {
    if (this.stopped) {
      return;
    }
    if (this.polling) {
      this.repoll = true;
      return;
    }
    this.polling = true;
    try {
      this._apply(await this.client.getVolume());
    } catch (e) {
      this._markUnreachable(e);
    } finally {
      this.polling = false;
      if (!this.stopped) {
        const again = this.repoll;
        this.repoll = false;
        this._schedule(again ? 0 : this.pollMs);
      }
    }
  }

  _apply(snap) {
    const prev = this.state;
    const top = topPercent(snap.safety_limit_percent, this.maxPercent);
    this.state = {
      reachable: true,
      connected: snap.connected === true,
      muted: snap.muted === true,
      percent: typeof snap.percent === 'number' ? snap.percent : null,
      levelDb: snap.level_db,
      top,
      limitDb: snap.safety_limit_db,
      premutePercent: typeof snap.premute_percent === 'number' ? snap.premute_percent : null,
      unlocked: snap.unlocked === true,
    };
    const s = this.state;

    if (prev.reachable !== true) {
      this.log.info(prev.reachable === false ? 'controller reachable again' : 'controller reachable');
      this.lastUnreachableLog = 0;
    }
    if (prev.connected !== s.connected) {
      if (s.connected) {
        this.log.info(`mixer connected: ${fmtDb(s.levelDb)}${s.muted ? ' (muted)' : ''}`);
      } else {
        this.log.warn('mixer not connected to the controller; fan shows No Response');
      }
    }
    if (prev.top !== s.top) {
      if (s.top) {
        this.log.info(`safe range: fan 0-100% = controller 0-${s.top}% (limit ${fmtDb(s.limitDb)})`);
      } else {
        this.log.warn('controller did not report a safety limit; refusing all volume writes');
      }
    }
    const above = s.top && !s.muted && s.percent !== null && s.percent > s.top;
    if (above && !this.warnedAbove) {
      this.log.warn(`volume ${fmtDb(s.levelDb)} is above the safe range (unlocked on the controller?); fan shows 100%`);
    }
    this.warnedAbove = above;

    this._push();
  }

  _markUnreachable(e) {
    const now = Date.now();
    if (this.state.reachable !== false || now - this.lastUnreachableLog >= REMIND_EVERY_MS) {
      this.log.warn(`controller unreachable (${e.message}); fan shows No Response`);
      this.lastUnreachableLog = now;
    }
    this.state = { ...this.state, reachable: false };
    this._push();
  }

  _usable() {
    const s = this.state;
    return s.reachable === true && s.connected === true && s.percent !== null;
  }

  _commError() {
    return new this.hap.HapStatusError(this.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  }

  /** Push current state (or No Response) to HomeKit. */
  _push() {
    if (!this.fan) {
      return;
    }
    const C = this.hap.Characteristic;
    if (!this._usable()) {
      this.fan.updateCharacteristic(C.Active, this._commError());
      this.fan.updateCharacteristic(C.RotationSpeed, this._commError());
      return;
    }
    this.fan.updateCharacteristic(C.Active, this._activeValue());
    this.fan.updateCharacteristic(C.RotationSpeed, this._fanValue());
  }

  _activeValue() {
    const C = this.hap.Characteristic;
    return this.state.muted ? C.Active.INACTIVE : C.Active.ACTIVE;
  }

  _fanValue() {
    const s = this.state;
    // While muted, show the level unmute will restore rather than 0.
    const p = s.muted ? (s.premutePercent ?? s.percent) : s.percent;
    if (this.expect && Math.abs(p - this.expect.percent) <= EXPECT_TOLERANCE) {
      return this.expect.fan;
    }
    this.expect = null;
    return fanFromPercent(p, s.top);
  }

  // ------------------------------------------------------------- HomeKit

  _getActive() {
    if (!this._usable()) {
      throw this._commError();
    }
    return this._activeValue();
  }

  _getSpeed() {
    if (!this._usable()) {
      throw this._commError();
    }
    return this._fanValue();
  }

  _ignoreReadOnly(what, value) {
    this.log.info(`read-only: ignored HomeKit ${what} = ${value}`);
    setTimeout(() => this._push(), 300); // snap the tile back to the real state
  }

  _write(fn) {
    const p = this.writeChain.then(fn);
    this.writeChain = p.catch(() => {});
    return p;
  }

  async _setActive(value) {
    if (this.readOnly) {
      return this._ignoreReadOnly('Active', value);
    }
    if (!this._usable()) {
      throw this._commError();
    }
    const C = this.hap.Characteristic;
    const wantOn = value === C.Active.ACTIVE;
    if (wantOn === !this.state.muted) {
      return;
    }
    try {
      await this._write(async () => {
        if (wantOn) {
          await this.client.unmute();
        } else {
          await this.client.mute();
        }
      });
      this.log.info(wantOn ? 'unmute (restores pre-mute level)' : 'mute');
      // The controller applies mute on its next loop tick, so its reply can
      // lag; record the intent and re-read shortly.
      this.state = { ...this.state, muted: !wantOn };
      this._schedule(MUTE_SETTLE_MS);
    } catch (e) {
      this.log.error(`${wantOn ? 'unmute' : 'mute'} failed: ${e.message}`);
      this._schedule(0);
      throw this._commError();
    }
  }

  async _setSpeed(value) {
    if (this.readOnly) {
      return this._ignoreReadOnly('RotationSpeed', value);
    }
    if (!this._usable()) {
      throw this._commError();
    }
    const fan = Math.round(Number(value));
    if (fan <= 0) {
      // Dragging to 0 turns the fan off: mute, so the level can be restored.
      return this._setActive(this.hap.Characteristic.Active.INACTIVE);
    }
    if (!this.state.top) {
      this.log.error('safe range unknown; refusing to change volume');
      throw this._commError();
    }
    this.pendingFan = fan;
    clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => this._flushSpeed(), SPEED_DEBOUNCE_MS);
  }

  async _flushSpeed() {
    const fan = this.pendingFan;
    const top = this.state.top;
    if (!top || this.stopped) {
      return;
    }
    const percent = percentFromFan(fan, top);
    this.expect = { fan, percent };
    try {
      const snap = await this._write(() => this.client.setPercent(percent));
      this.log.info(`volume: fan ${fan}% -> ${percent}% of arc = ${fmtDb(snap && snap.level_db)}`);
      if (snap) {
        this._apply(snap);
      }
    } catch (e) {
      this.expect = null;
      this.log.error(`set volume (fan ${fan}%) failed: ${e.message}`);
      this._schedule(0);
    }
  }
}

module.exports = { DM3VolumePlatform, PLATFORM_NAME, PLUGIN_NAME };
