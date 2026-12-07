import { Bond, BondState } from '../interface/Bond';
import { BondAccessory } from '../platformAccessory';
import { BondPlatform } from '../platform';
import { BondPlatformConfig } from '../interface/config';
import { PlatformAccessory } from 'homebridge';
import { Device } from '../interface/Device';
import { ButtonService, FanService, LightbulbService, SwitchService } from '../Services';
import { Observer } from '../Observer';

export class CeilingFanAccessory implements BondAccessory  {
  platform: BondPlatform
  accessory: PlatformAccessory
  fanService: FanService

  increaseSpeedService?: ButtonService
  decreaseSpeedService?: ButtonService

  lightService?: LightbulbService
  toggleLightService?: ButtonService
  dimmerService?: SwitchService

  upLightService?: LightbulbService
  toggleUpLightService?: ButtonService
  upLightDimmerService?: SwitchService

  downLightService?: LightbulbService
  toggleDownLightService?: ButtonService
  downLightDimmerService?: SwitchService

  increaseBrightnessService?: SwitchService
  decreaseBrightnessService?: SwitchService

  minStep: number
  maxValue: number
  values: number[]
  private ultraLowDeviceId?: string
  private egloSpeed?: number
  private egloPower?: boolean
  private egloPending = 0
  private egloTail: Promise<void> = Promise.resolve()

  constructor(
    platform: BondPlatform,
    accessory: PlatformAccessory,
    bond: Bond) {
    const config = platform.config as BondPlatformConfig;
    this.platform = platform;
    this.accessory = accessory;

    const fanSpeedValues = config.fan_speed_values;
    const includeDimmer = config.include_dimmer;
    const includeToggle = config.include_toggle_state;
    const device: Device = accessory.context.device;

    const mapping = bond.config.ultra_low_fans?.find(item => item.fan_device_id === device.id);
    if (mapping) {
      if (device.properties?.max_speed === 5 && Device.canSetSpeed(device) && Device.hasOffOn(device)) {
        this.ultraLowDeviceId = mapping.ultra_low_device_id;
      } else {
        this.platform.error(accessory, 'Ultra-low requires a fan with five Bond speeds and TurnOn, TurnOff and SetSpeed actions.');
      }
    }

    this.values = this.ultraLowDeviceId ? [1, 2, 3, 4, 5, 6] : Device.fanSpeeds(device);
    this.minStep = this.ultraLowDeviceId ? 100 / 6 : Math.floor(100 / this.values.length);
    this.maxValue = this.ultraLowDeviceId ? 100 : this.minStep * this.values.length;
    if (fanSpeedValues && !this.ultraLowDeviceId) {
      this.minStep = 1;
      this.maxValue = this.values.length;
    }
    
    this.fanService = new FanService(platform, accessory);

    if (device.properties?.max_speed === undefined) {
      if (Device.canIncreaseDecreaseSpeed(device)) {
        this.increaseSpeedService = new ButtonService(platform, accessory, `${accessory.displayName} Increase Speed`, 'IncreaseSpeed');
        this.decreaseSpeedService = new ButtonService(platform, accessory, `${accessory.displayName} Decrease Speed`, 'DecreaseSpeed');
      } else {
        this.removeService(`${accessory.displayName} Increase Speed`);
        this.removeService(`${accessory.displayName} Decrease Speed`);
        this.platform.error(accessory, 'Fan Speed is not supported (missing max_speed property or IncreaseSpeed/DescreaseSpeed actions).');
      }
    }

    if (Device.CFhasUpDownLight(device)) {
      this.upLightService = new LightbulbService(platform, accessory, `${accessory.displayName} Up Light`, 'UpLight');
      this.downLightService = new LightbulbService(platform, accessory, `${accessory.displayName} Down Light`, 'DownLight');

      if (includeToggle) {
        this.toggleUpLightService = new ButtonService(platform, accessory, 'Toggle Up Light State', 'ToggleUpLight');
        this.toggleDownLightService = new ButtonService(platform, accessory, 'Toggle Down Light State', 'ToggleDownLight');
      } else {
        // Remove services if previously added
        this.removeService('Toggle Up Light State');
        this.removeService('Toggle Down Light State');
      } 

      if (includeDimmer && Device.HasDimmer(device)) {
        this.upLightDimmerService = new SwitchService(platform, accessory, `${accessory.displayName} Up Light Dimmer`, 'UpLight');
        this.downLightDimmerService = new SwitchService(platform, accessory, `${accessory.displayName} Down Light Dimmer`, 'DownLight');
      } else {
        // Remove services if previously added
        this.removeService(`${accessory.displayName} Up Light Dimmer`);
        this.removeService(`${accessory.displayName} Down Light Dimmer`);
      }
    } else if (Device.CFhasLightbulb(device)) {
      this.lightService = new LightbulbService(platform, accessory, `${accessory.displayName} Light`);
      if (includeToggle) {
        this.toggleLightService = new ButtonService(platform, accessory, 'Toggle Light State', 'ToggleState');
      } else {
        this.removeService('Toggle Light State');
      } 

      if (includeDimmer && Device.HasDimmer(device)) {
        this.dimmerService = new SwitchService(platform, accessory, `${accessory.displayName} Dimmer`, 'Dimmer');
      } else {
        // Remove service if previously added
        this.removeService(`${accessory.displayName} Dimmer`);
      }
    }

    if (includeDimmer && Device.HasSeparateDimmers(device)) {
      this.increaseBrightnessService = new SwitchService(platform, accessory, `${accessory.displayName} Increase Brightness`, 'IncreaseBrightness');
      this.decreaseBrightnessService = new SwitchService(platform, accessory, `${accessory.displayName} Decrease Brightness`, 'DecreaseBrightness');
    } else {
      // Remove service if previously added
      this.removeService(`${accessory.displayName} Increase Brightness`);
      this.removeService(`${accessory.displayName} Decrease Brightness`);
    }

    this.observe(bond);
  }

  updateState(state: BondState) {
    if (this.ultraLowDeviceId) {
      this.updateEgloState(state);
    } else {
      // Power
      this.fanService.on.updateValue(state.power === 1);
    
      // Speed
      if (this.fanService.rotationSpeed) {
        let value = 0;
        if (state.speed && state.power === 1) {
          const index = this.values.indexOf(state.speed) + 1;
          const step = index * this.minStep;
          value = step;
        }
        this.fanService.rotationSpeed.updateValue(value);
      }
    }

    // Rotation direction
    if (this.fanService.rotationDirection) {
      let direction = 0;
      if (state.direction) {
        // Bond state direction is 1 / -1, Homekit direction is 1 / 0
        direction = state.direction === 1 ? 1 : 0;
        this.fanService.rotationDirection.updateValue(direction);
      }
    }

    // Light
    if (this.lightService) {
      this.lightService.updateState(state);
    }

    // Up Light
    if (this.upLightService) {
      this.upLightService.updateState(state);
    }

    // Down Light
    if (this.downLightService) {
      this.downLightService.updateState(state);
    }
  }

  private updateEgloState(state: BondState): void {
    if (this.egloPending > 0) {
      return;
    }
    if (this.egloPower !== undefined) {
      this.fanService.on.updateValue(this.egloPower);
      if (this.fanService.rotationSpeed && this.egloSpeed !== undefined) {
        this.fanService.rotationSpeed.updateValue(this.egloPower ? this.egloSpeed * this.minStep : 0);
      }
      return;
    }
    if (state.power !== undefined) {
      this.fanService.on.updateValue(state.power === 1);
    }
    if (this.fanService.rotationSpeed && state.power !== undefined) {
      if (state.power === 0) {
        this.fanService.rotationSpeed.updateValue(0);
      } else if (state.speed !== undefined && state.speed >= 1 && state.speed <= 5) {
        this.fanService.rotationSpeed.updateValue((state.speed + 1) * this.minStep);
      }
    }
  }

  private async setEgloSpeed(bond: Bond, device: Device, speed: number): Promise<void> {
    if (speed === 1) {
      if (!this.ultraLowDeviceId) {
        throw new Error('Ultra-low device ID is not configured.');
      }
      await bond.api.setUltraLow(this.ultraLowDeviceId);
    } else {
      await bond.api.setEgloFanSpeed(device, speed - 1);
    }
    this.egloSpeed = speed;
    this.egloPower = true;
    this.fanService.on.updateValue(true);
    this.fanService.rotationSpeed?.updateValue(speed * this.minStep);
  }

  private runEgloCommand(kind: string, command: () => Promise<void>): Promise<void> {
    this.egloPending++;
    let started = false;
    let warned = false;
    const warning = setTimeout(() => {
      warned = true;
      const stage = started ? 'executing' : 'waiting for an earlier fan command';
      this.platform.log.warn(`[${this.accessory.displayName}] EGLO fan ${kind} command has been pending for 5 seconds (${stage}).`);
    }, 5000);
    const result = this.egloTail.then(() => {
      started = true;
      return command();
    });
    this.egloTail = result.then(() => undefined, () => undefined);
    return result.finally(() => {
      clearTimeout(warning);
      if (warned) {
        this.platform.log.info(`[${this.accessory.displayName}] EGLO fan ${kind} command is no longer pending.`);
      }
      this.egloPending--;
    });
  }

  private observe(bond: Bond): void {
    const device: Device = this.accessory.context.device;
    this.observeFanPower(bond, device);
    this.observeFanSpeed(bond, device);
    this.observeFanDirection(bond, device);
    this.observeFanIncreaseSpeed(bond, device);
    this.observeFanDecreaseSpeed(bond, device);

    if (this.lightService) {
      this.lightService.observe(this.platform, bond, this.accessory);
    }
    this.observeLightToggle(bond, device, this.toggleLightService);
    this.observeLightDimmer(bond, device, this.dimmerService);

    if (this.upLightService) {
      this.upLightService.observe(this.platform, bond, this.accessory);
    }
    this.observeLightToggle(bond, device, this.toggleUpLightService);
    this.observeLightDimmer(bond, device, this.upLightDimmerService);

    if (this.downLightService) {
      this.downLightService.observe(this.platform, bond, this.accessory);
    }
    this.observeLightToggle(bond, device, this.toggleDownLightService);
    this.observeLightDimmer(bond, device, this.downLightDimmerService);

    this.observeLightIncreaseBrightness(bond, device, this.decreaseBrightnessService);
    this.observeLightDecreaseBrightness(bond, device, this.increaseBrightnessService);

    // Set initial state
    bond.api.getState(device.id).then(state => {
      this.updateState(state);
    });
  }

  private observeFanPower(bond: Bond, device: Device) {
    if (!Device.hasOffOn(device)) {
      this.platform.error(this.accessory, 'CeilingFanAccessory does not have required actions for fan service.');
      return;
    }

    Observer.set(this.fanService.on, async (value) => {
      if (this.ultraLowDeviceId) {
        try {
          await this.runEgloCommand('power', async () => {
            if (value === true && this.egloSpeed !== undefined) {
              await this.setEgloSpeed(bond, device, this.egloSpeed);
            } else {
              await bond.api.setEgloFanPower(device, value === true);
              this.egloPower = value === true;
              this.fanService.on.updateValue(this.egloPower);
              if (!this.egloPower) {
                this.fanService.rotationSpeed?.updateValue(0);
              }
            }
          });
        } catch (error) {
          this.platform.error(this.accessory, `Error setting EGLO fan power: ${error}`);
          throw error;
        }
        return;
      }
      await bond.api.toggleFan(device, value)
        .then(() => { 
          this.platform.debug(this.accessory, `Set fan power: ${value}`);
        })
        .catch((error: string) => {
          this.platform.error(this.accessory, `Error setting fan power: ${error}`);
        });
    }, {
      onRequest: (value, current) => this.platform.debug(
        this.accessory, `HomeKit fan power request: ${value} (current: ${current})`),
    });
  }

  private observeFanSpeed(bond: Bond, device: Device) {
    if (!this.fanService.rotationSpeed) {
      return;
    }

    const props = {
      maxValue: this.maxValue,
      minStep: this.minStep,
    };
    this.fanService.rotationSpeed.setProps(props);

    Observer.set(this.fanService.rotationSpeed, async (step) => {
      if (this.ultraLowDeviceId) {
        const speed = Math.round(Number(step) / this.minStep);
        if (!Number.isFinite(speed) || speed < 0 || speed > 6) {
          throw new Error(`Invalid EGLO fan speed: ${step}`);
        }
        try {
          await this.runEgloCommand('speed', async () => {
            if (speed === 0) {
              await bond.api.setEgloFanPower(device, false);
              this.egloPower = false;
              this.fanService.on.updateValue(false);
              this.fanService.rotationSpeed?.updateValue(0);
            } else {
              await this.setEgloSpeed(bond, device, speed);
            }
          });
        } catch (error) {
          this.platform.error(this.accessory, `Error setting EGLO fan speed: ${error}`);
          throw error;
        }
        return;
      }
      if (step === 0) {
        // Step of 0 is the same as turning the fan off. This is handled in the fan power observer
        return;
      } 
      const index = step as number / this.minStep - 1;
      const speed = this.values[index];

      await bond.api.setFanSpeed(device, speed)
        .then(() => {
          this.platform.debug(this.accessory, `Set fan speed: ${speed}`);
        })
        .catch((error: string) => {
          this.platform.error(this.accessory, `Error setting fan speed: ${error}`);
          throw error;
        });
    }, {
      onRequest: (value, current) => this.platform.debug(
        this.accessory, `HomeKit fan speed request: ${value} (current: ${current})`),
    });
  }

  private observeFanDirection(bond: Bond, device: Device) {
    if (!this.fanService.rotationDirection) {
      return;
    }

    Observer.set(this.fanService.rotationDirection, async (value) => {
      await bond.api.toggleDirection(device)
        .then(() => {
          this.platform.debug(this.accessory, `Set fan direction: ${value}`);
        })
        .catch((error: string) => {
          this.platform.error(this.accessory, `Error setting fan direction: ${error}`);
        });
    });
  }

  private observeFanIncreaseSpeed(bond: Bond, device: Device) {
    if (!this.increaseSpeedService) {
      return;
    }

    Observer.set(this.increaseSpeedService.on, async (value) => {
      await bond.api.increaseSpeed(device)
        .then(() => {
          this.platform.debug(this.accessory, `Increased fan speed: ${value}`);
        })
        .catch((error: string) => {
          this.platform.error(this.accessory, `Error increasing fan speed: ${error}`);
        });
    }, { resetToFalse: true });
  }

  private observeFanDecreaseSpeed(bond: Bond, device: Device) {
    if (!this.decreaseSpeedService) {
      return;
    }

    Observer.set(this.decreaseSpeedService.on, async (value) => {
      await bond.api.decreaseSpeed(device)
        .then(() => {
          this.platform.debug(this.accessory, `Decreased fan speed: ${value}`);
        })
        .catch((error: string) => {
          this.platform.error(this.accessory, `Error decreasing fan speed: ${error}`);
        });
    }, { resetToFalse: true });
  }

  private observeLightToggle(bond: Bond, device: Device, service?: ButtonService) {
    if (!service) {
      return;
    }

    Observer.set(service.on, async (_) => {
      let promise: Promise<void>;

      const subtype = service.subType;
      if(subtype === 'UpLight' || subtype === 'ToggleUpLight') {
        promise = bond.api.toggleState(device, 'up_light');
      } else if(subtype === 'DownLight' || subtype === 'ToggleDownLight') {
        promise = bond.api.toggleState(device, 'down_light');
      } else {
        promise = bond.api.toggleState(device, 'light');
      }
      
      await promise
        .then(() => {
          this.platform.debug(this.accessory, 'Light state toggled');
        })
        .catch((error: string) => {
          this.platform.error(this.accessory, `Error toggling light state: ${error}`);
        });
    }, { resetToFalse: true });
  }

  private observeLightDimmer(bond: Bond, device: Device, service?: SwitchService) {
    if (!service) {
      return;
    }

    Observer.set(service.on, async (value) => {
      let promise: Promise<void>;

      if (value === true) {
        const subtype = service.subType;
        if(subtype === 'UpLight') {
          promise = bond.api.startUpLightDimmer(device);
        } else if(subtype === 'DownLight') {
          promise = bond.api.startDownLightDimmer(device);
        } else {
          promise = bond.api.startDimmer(device);
        }
      } else {
        promise = bond.api.stop(device);
      }

      await promise
        .then(() => {
          this.platform.debug(this.accessory, `Toggled dimmer: ${value}`);
        })
        .catch((error: string) => {
          this.platform.error(this.accessory, `Error toggling dimmer: ${error}`);
        });
    });
  }

  private observeLightIncreaseBrightness(bond: Bond, device: Device, downService?: SwitchService) {
    if (!this.increaseBrightnessService) {
      return;
    }

    Observer.set(this.increaseBrightnessService.on, async (value) => {
      let promise: Promise<void>;

      if (value === true) {
        if (downService) {
          bond.api.stop(device);
          downService.on.updateValue(false);
        }
        promise = bond.api.startIncreasingBrightness(device);
      } else {
        promise = bond.api.stop(device);
      }

      await promise
        .then(() => {
          this.platform.debug(this.accessory, `Increased Brightness: ${value}`);
        })
        .catch((error: string) => {
          this.platform.error(this.accessory, `Error increasing brightness: ${error}`);
        });
    });
  }

  private observeLightDecreaseBrightness(bond: Bond, device: Device, upService?: SwitchService) {
    if (!this.decreaseBrightnessService) {
      return;
    }

    Observer.set(this.decreaseBrightnessService.on, async (value) => {
      let promise: Promise<void>;

      if (value === true) {
        if (upService) {
          bond.api.stop(device);
          upService.on.updateValue(false);
        }
        promise = bond.api.startDecreasingBrightness(device);
      } else {
        promise = bond.api.stop(device);
      }

      await promise
        .then(() => {
          this.platform.debug(this.accessory, `Decreased Brightness: ${value}`);
        })
        .catch((error: string) => {
          this.platform.error(this.accessory, `Error decreasing brightness: ${error}`);
        });
    });
  }

  private removeService(serviceName: string) {
    const service = this.accessory.getService(serviceName);
    if (service) {
      this.accessory.removeService(service);
      this.platform.log(`Removing Service ${serviceName}`);
    }
  }
}
