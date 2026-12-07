export const duties = {
  trash: { name: "垃圾輪值", icon: "🍃", complete: "我倒完了", early: "我提早倒完了" },
  cleaning: { name: "清潔輪值", icon: "🧹", complete: "我清潔完了", early: "我提早清潔完了" }
};

const roundsAhead = 3;

export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function newRotation(order) {
  return {
    revision: 0,
    order: [...order],
    slots: Array.from({ length: roundsAhead }, (_, offset) => order.map(id => ({ id, round: offset + 1 }))).flat()
  };
}

function legacySlots(source) {
  // Older installations kept only the current queue and skipped turns.
  return source.order.flatMap((id, index) => {
    const current = source.queue.indexOf(id);
    const credits = source.credits?.[id] ?? 0;
    const completed = (source.futureCompleted?.[id] ?? []).slice().sort((a, b) => a - b);
    let round = current >= 0 && credits === 0
      ? source.round
      : source.round + 1 + credits - Number(current >= 0);
    if (round > source.round) {
      for (const skipped of completed) {
        if (skipped > round) break;
        round += 1;
      }
    }
    return Array.from({ length: roundsAhead }, () => {
      while (completed.includes(round)) round += 1;
      const slot = { id, round, position: round === source.round ? current : index };
      round += 1;
      return slot;
    });
  }).sort((a, b) => a.round - b.round || a.position - b.position).map(({ id, round }) => ({ id, round }));
}

export function scheduledSlots(rotation) {
  return rotation.slots ?? (Array.isArray(rotation.queue) ? legacySlots(rotation) : []);
}

export function scheduledRotation(source) {
  return {
    revision: source.revision, order: source.order, slots: scheduledSlots(source),
    ...(source.lastClear && { lastClear: source.lastClear })
  };
}

export function startingRounds(slots) {
  const rounds = new Map();
  for (const slot of slots) {
    if (!rounds.has(slot.id)) rounds.set(slot.id, slot.round);
  }
  return Object.fromEntries(rounds);
}

const validSlotRound = round => Number.isSafeInteger(round) && round > 0;

function hasFullSchedule(slots, order) {
  if (!Array.isArray(slots) || slots.length !== order.length * roundsAhead) return false;
  return order.every(id => {
    const turns = slots.filter(slot => slot?.id === id);
    return turns.length === roundsAhead && turns.every(({ round }, i) =>
      validSlotRound(round) && (i === 0 || turns[i - 1].round < round));
  });
}

function rebuildSchedule(slots, order) {
  const usable = Array.isArray(slots)
    ? slots.filter(slot => order.includes(slot?.id) && validSlotRound(slot.round)) : [];
  const firstRound = usable.reduce((round, slot) => Math.min(round, slot.round), usable[0]?.round ?? 1);
  return order.flatMap(id => {
    const rounds = [...new Set(usable.filter(slot => slot.id === id).map(slot => slot.round))]
      .sort((a, b) => a - b).slice(0, roundsAhead);
    // Keep known gaps in pending rounds, such as a turn already completed early.
    while (rounds.length < roundsAhead) {
      const round = rounds.length ? rounds.at(-1) + 1 : firstRound;
      if (!validSlotRound(round)) throw new AppError(400, "輪次超出可設定範圍。");
      rounds.push(round);
    }
    return rounds.map(round => ({ id, round }));
  }).sort((a, b) => a.round - b.round || order.indexOf(a.id) - order.indexOf(b.id));
}

function numberSlots(slots, rounds) {
  const next = { ...rounds };
  return slots.map(({ id }) => {
    const round = next[id]++;
    if (!Number.isSafeInteger(round)) throw new AppError(400, "輪次超出可設定範圍。");
    return { id, round };
  });
}

function preserveRounds(slots, previous) {
  const rounds = new Map();
  for (const slot of previous) {
    if (!rounds.has(slot.id)) rounds.set(slot.id, []);
    rounds.get(slot.id).push(slot.round);
  }
  return slots.map(({ id }) => ({ id, round: rounds.get(id).shift() }));
}

export function publicRotation(rotation, residentId, admin) {
  const stored = scheduledSlots(rotation);
  const needsRepair = !hasFullSchedule(stored, rotation.order);
  const slots = needsRepair ? rebuildSchedule(stored, rotation.order) : stored;
  const first = slots[0];
  const visible = rotation.order.length;
  return {
    round: first.round,
    revision: rotation.revision,
    queue: slots.slice(0, visible).filter(slot => slot.round === first.round).map(slot => slot.id),
    next: slots[1]?.id ?? first.id,
    turns: slots.slice(0, visible),
    later: slots.slice(visible),
    ...(needsRepair && { needsRepair }),
    credits: rotation.credits?.[residentId] ?? 0,
    ...(admin && { order: rotation.order })
  };
}

export function updateRotation(source, command, actor, residentIds) {
  if (command.revision !== source.revision) {
    throw new AppError(409, "排班剛更新，請看最新順序再操作。");
  }

  const rotation = structuredClone(scheduledRotation(source));
  rotation.revision += 1;
  const { slots } = rotation;
  if (command.type === "reorder") {
    if (!actor.admin) throw new AppError(403, "只有管理員可以重新排序班表。");
    rotation.slots = rebuildSchedule(slots, rotation.order);
    return {
      rotation,
      event: { type: "edit", reordered: true, duty: command.duty, round: rotation.slots[0].round, actor: actor.id }
    };
  }
  if (!hasFullSchedule(slots, rotation.order)) {
    throw new AppError(409, "請由管理員先重新排序班表。");
  }
  const event = { type: command.type, duty: command.duty, round: slots[0].round, actor: actor.id };

  switch (command.type) {
    case "complete": {
      const index = slots.findIndex(slot => slot.id === actor.id);
      if (index < 0) throw new AppError(400, "找不到你的班次。");
      const [completed] = slots.splice(index, 1);
      const round = slots.findLast(slot => slot.id === actor.id).round + 1;
      if (!Number.isSafeInteger(round)) throw new AppError(400, "輪次超出可設定範圍。");
      slots.push({ id: actor.id, round });
      Object.assign(event, {
        round: completed.round, assigned: actor.id, early: index > 0, skipped: [],
        notification: { to: slots[0].id, round: slots[0].round, status: "pending" }
      });
      break;
    }
    case "swap": {
      const { first, second, agreed } = command;
      // Older clients submitted the two resident IDs in the current round.
      const indexOf = value => Number.isInteger(value) ? value
        : slots.findIndex(slot => slot.id === value && slot.round === slots[0].round);
      const a = indexOf(first);
      const b = indexOf(second);
      if (agreed !== true || a === b || !slots[a] || !slots[b] || slots[a].round !== slots[b].round) {
        throw new AppError(400, "請選同一輪的兩個班次，並確認雙方都同意。");
      }
      const original = [...slots];
      Object.assign(event, { first: slots[a].id, second: slots[b].id, round: slots[a].round });
      [slots[a], slots[b]] = [slots[b], slots[a]];
      rotation.slots = preserveRounds(slots, original);
      break;
    }
    case "edit": {
      if (!actor.admin) throw new AppError(403, "只有管理員可以編輯整張班表。");
      const { positions, rounds } = command;
      if (!Array.isArray(positions) || positions.length !== slots.length
          || new Set(positions).size !== slots.length
          || !positions.every(index => Number.isInteger(index) && index >= 0 && index < slots.length)
          || !rounds || typeof rounds !== "object" || Array.isArray(rounds)
          || Object.keys(rounds).length !== residentIds.length
          || !residentIds.every(id => Object.hasOwn(rounds, id) && Number.isSafeInteger(rounds[id])
            && rounds[id] >= 1 && rounds[id] <= Number.MAX_SAFE_INTEGER - roundsAhead)) {
        throw new AppError(400, "請為每位室友填入有效的輪次，並保留全部班次。");
      }
      rotation.slots = numberSlots(positions.map(index => slots[index]), rounds);
      event.round = rotation.slots[0].round;
      break;
    }
    case "order": {
      if (!actor.admin) throw new AppError(403, "只有管理員可以設定預設順序。");
      const { order } = command;
      if (!Array.isArray(order) || order.length !== residentIds.length
          || new Set(order).size !== residentIds.length || !order.every(id => residentIds.includes(id))) {
        throw new AppError(400, "請將每位室友排入順序一次。");
      }
      const visible = slots.slice(0, residentIds.length);
      const future = slots.slice(residentIds.length)
        .sort((a, b) => a.round - b.round || order.indexOf(a.id) - order.indexOf(b.id));
      Object.assign(event, { before: rotation.order, after: order });
      rotation.order = [...order];
      rotation.slots = preserveRounds([...visible, ...future], slots);
      break;
    }
    default:
      throw new AppError(400, "無法辨識這個操作。");
  }
  return { rotation, event };
}
