import { Characteristic, CharacteristicValue } from 'homebridge';

export class Observer {
  public static set(
    characteristic: Characteristic,
    set: (value: CharacteristicValue) => Promise<void>,
    options: {
      resetToFalse?: boolean;
      onRequest?: (value: CharacteristicValue, current: CharacteristicValue | null) => void;
    } = {}) {
    characteristic 
      .onSet(async (value: CharacteristicValue) => {
        options.onRequest?.(value, characteristic.value);
        // Avoid doing anything when the device is in the requested state
        if (value === characteristic.value) {
          return;
        }

        if (options.resetToFalse && value !== true) {
          return;
        }

        await set(value);

        if (options.resetToFalse) {
          setTimeout(() => {
            characteristic.updateValue(false);
          }, 500);
        }
      });
  }
}
