import { useMemo } from 'react';
import { useModelContext } from '../context';
import { batteryTemperatureSamples, mergeTemperatureSamples, type Charge, type Trip } from '../../data/ha/measurements';

export function useRecordTemperatures(record: Trip | Charge | undefined, active = false) {
  const m = useModelContext();
  const permitted = m.canSee('mileage');
  return useMemo(() => {
    if (!record || !permitted) return [];
    const lastSample = 'speeds' in record
      ? Math.max(record.startedAt + (record.durationMin ?? 0) * 60_000, record.speeds.at(-1)?.at ?? 0, record.route.at(-1)?.at ?? 0)
      : record.powerTimeline?.at(-1)?.at ?? record.powers.at(-1)?.at ?? record.startedAt;
    const start = record.startedAt;
    const end = record.endedAt ?? (active ? Date.now() : Math.max(lastSample, record.batteryTemperatures?.at(-1)?.at ?? 0));
    return mergeTemperatureSamples(start, end, undefined,
      undefined,
      !m.simulated ? batteryTemperatureSamples(m.cloudRecords.frames, start, end) : undefined,
      record.batteryTemperatures);
  }, [record, active, permitted, m.simulated, m.cloudRecords.frames]);
}
