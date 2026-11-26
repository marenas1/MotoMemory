import type {
  MaintenanceDefinition,
  MaintenanceRecord,
  MaintenanceOutlookItem,
} from "@/lib/domain/types";

function roundToSupportedPrecision(value: number): number {
  return Math.round(value * 100) / 100;
}

export function calculateMaintenanceOutlook(
  currentMileage: number | null | undefined,
  definition: MaintenanceDefinition,
  records: MaintenanceRecord[] = [],
): MaintenanceOutlookItem {
  const base = {
    definitionId: definition.id,
    name: definition.name,
    currentMileage:
      typeof currentMileage === "number" && Number.isFinite(currentMileage) && currentMileage >= 0
        ? currentMileage
        : null,
    intervalValue: definition.intervalValue ?? definition.intervalMiles,
    intervalUnit: definition.intervalUnit ?? "mi",
    ...(definition.scheduleCheckpoints?.length ? {
      scheduleCheckpoints: definition.scheduleCheckpoints,
      scheduleTimeLimitUncalculated: true,
    } : {}),
    lastServiceRecordId: null,
    lastServiceMileage: null,
    source: definition.source,
    sourceManualId: definition.sourceManualId ?? null,
    sourcePageStart: definition.sourcePageStart ?? null,
    sourcePageEnd: definition.sourcePageEnd ?? null,
    sourcePrintedPageLabel: definition.sourcePrintedPageLabel ?? null,
    rawOcrContext: definition.rawOcrContext ?? null,
    sourceHref: definition.sourceHref ?? null,
  };

  if (definition.intervalUnit === "months") {
    const months = definition.intervalValue;
    const linked = records.filter((record) => record.definitionId === definition.id);
    if (!definition.id?.trim() || !definition.motorcycleId?.trim() ||
        !Number.isInteger(months) || !months || months <= 0 || months > 1200 ||
        linked.some((record) => record.motorcycleId !== definition.motorcycleId ||
          !Number.isFinite(record.performedMileage) || record.performedMileage < 0 ||
          (base.currentMileage !== null && record.performedMileage > base.currentMileage))) {
      return { ...base, intervalMiles: null, dueMileage: null, remainingMiles: null,
        dueDate: null, lastServiceDate: null, status: "unknown" };
    }
    if (!linked.length) {
      return { ...base, intervalMiles: null, dueMileage: null, remainingMiles: null,
        dueDate: null, lastServiceDate: null, status: "not_recorded" };
    }
    const maximumMileage = Math.max(...linked.map((record) => record.performedMileage));
    const latestCandidates = linked.filter((record) => record.performedMileage === maximumMileage);
    if (latestCandidates.some((record) => !record.performedAt)) {
      return { ...base, intervalMiles: null, dueMileage: null, remainingMiles: null,
        dueDate: null, lastServiceDate: null, status: "unknown" };
    }
    const latest = [...latestCandidates].sort((a, b) =>
      (b.performedAt ?? "").localeCompare(a.performedAt ?? "") || b.id.localeCompare(a.id),
    )[0];
    const date = latest.performedAt ? new Date(latest.performedAt) : null;
    if (!date || !Number.isFinite(date.getTime()) || date.getTime() > Date.now() ||
        linked.some((record) => record.performedAt && new Date(record.performedAt).getTime() > date.getTime())) {
      return { ...base, intervalMiles: null, lastServiceRecordId: latest.id,
        lastServiceMileage: latest.performedMileage, dueMileage: null, remainingMiles: null,
        dueDate: null, lastServiceDate: null, status: "unknown" };
    }
    const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
    const dueDate = target.toISOString().slice(0, 10);
    const today = new Date().toISOString().slice(0, 10);
    return { ...base, intervalMiles: null, lastServiceRecordId: latest.id,
      lastServiceMileage: latest.performedMileage, dueMileage: null, remainingMiles: null,
      lastServiceDate: date.toISOString().slice(0, 10), dueDate,
      status: dueDate < today ? "overdue" : dueDate === today ? "due" : "upcoming" };
  }

  if (
    currentMileage === null ||
    currentMileage === undefined ||
    !Number.isFinite(currentMileage) ||
    currentMileage < 0 ||
    definition.intervalMiles === null ||
    !Number.isFinite(definition.intervalMiles) ||
    definition.intervalMiles <= 0
  ) {
    return {
      ...base,
      intervalMiles: null,
      dueMileage: null,
      remainingMiles: null,
      status: "unknown",
    };
  }

  if (
    typeof definition.id !== "string" ||
    definition.id.trim() === "" ||
    typeof definition.motorcycleId !== "string" ||
    definition.motorcycleId.trim() === ""
  ) {
    return {
      ...base,
      intervalMiles: roundToSupportedPrecision(definition.intervalMiles),
      dueMileage: null,
      remainingMiles: null,
      status: "unknown",
    };
  }

  const intervalMiles = roundToSupportedPrecision(definition.intervalMiles);
  if (!Number.isFinite(intervalMiles) || intervalMiles <= 0) {
    return {
      ...base,
      intervalMiles: null,
      dueMileage: null,
      remainingMiles: null,
      status: "unknown",
    };
  }

  const linkedRecords = records.filter(
    (record) => record.definitionId === definition.id,
  );

  if (
    linkedRecords.some(
      (record) => record.motorcycleId !== definition.motorcycleId,
    ) ||
    linkedRecords.some(
      (record) =>
        !Number.isFinite(record.performedMileage) ||
        record.performedMileage < 0,
    ) ||
    linkedRecords.some((record) => record.performedMileage > currentMileage)
  ) {
    return {
      ...base,
      intervalMiles,
      dueMileage: null,
      remainingMiles: null,
      status: "unknown",
    };
  }

  const applicableRecords = linkedRecords.filter(
    (record) => record.performedMileage <= currentMileage,
  );

  if (applicableRecords.length === 0) {
    return {
      ...base,
      intervalMiles,
      dueMileage: null,
      remainingMiles: null,
      status: "not_recorded",
    };
  }

  const latestRecord = [...applicableRecords].sort((left, right) => {
    if (left.performedMileage !== right.performedMileage) {
      return right.performedMileage - left.performedMileage;
    }

    if (right.id === left.id) return 0;
    return right.id > left.id ? 1 : -1;
  })[0];

  if (!latestRecord) {
    return {
      ...base,
      intervalMiles,
      dueMileage: null,
      remainingMiles: null,
      status: "unknown",
    };
  }

  const checkpoints = definition.scheduleCheckpoints;
  if (checkpoints?.length) {
    const valid = checkpoints.every((point, index) =>
      Number.isFinite(point.miles) && point.miles > 0 &&
      Number.isFinite(point.months) && point.months > 0 &&
      (index === 0 || (point.miles > checkpoints[index - 1].miles && point.months > checkpoints[index - 1].months)),
    );
    const next = valid ? checkpoints.find((point) => point.miles > latestRecord.performedMileage) : undefined;
    if (!next) {
      return { ...base, intervalMiles, lastServiceRecordId: latestRecord.id,
        lastServiceMileage: latestRecord.performedMileage, dueMileage: null,
        remainingMiles: null, status: "unknown" };
    }
    const remainingMiles = roundToSupportedPrecision(next.miles - currentMileage);
    return { ...base, intervalMiles, lastServiceRecordId: latestRecord.id,
      lastServiceMileage: latestRecord.performedMileage, dueMileage: next.miles,
      remainingMiles, status: remainingMiles < 0 ? "overdue" : remainingMiles === 0 ? "due" : "unknown" };
  }

  const dueMileage = roundToSupportedPrecision(
    latestRecord.performedMileage + intervalMiles,
  );
  if (!Number.isFinite(dueMileage)) {
    return {
      ...base,
      intervalMiles,
      dueMileage: null,
      remainingMiles: null,
      status: "unknown",
    };
  }

  const remainingMiles = roundToSupportedPrecision(dueMileage - currentMileage);

  return {
    ...base,
    intervalMiles,
    lastServiceRecordId: latestRecord.id,
    lastServiceMileage: latestRecord.performedMileage,
    dueMileage,
    remainingMiles,
    status:
      remainingMiles === 0
        ? "due"
        : remainingMiles > 0
          ? "upcoming"
          : "overdue",
  };
}

export function calculateMaintenanceOutlooks(
  currentMileage: number | null | undefined,
  definitions: MaintenanceDefinition[],
  records: MaintenanceRecord[] = [],
): MaintenanceOutlookItem[] {
  return definitions.map((definition) =>
    calculateMaintenanceOutlook(currentMileage, definition, records),
  );
}
