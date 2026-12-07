export const duties = {
  trash: { name: "垃圾輪值", icon: "🍃", complete: "我倒完了", substitute: "我幫忙倒完了" },
  cleaning: { name: "清潔輪值", icon: "🧹", complete: "我清潔完了", substitute: "我幫忙清潔完了" }
};

export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function newRotation(order) {
  return { round: 1, revision: 0, order: [...order], queue: [...order], credits: {} };
}

function advance(rotation, skipped = []) {
  while (true) {
    if (!rotation.queue.length) {
      rotation.round += 1;
      rotation.queue = [...rotation.order];
    }
    const next = rotation.queue[0];
    if (!rotation.credits[next]) return next;
    rotation.queue.shift();
    rotation.credits[next] -= 1;
    skipped.push({ resident: next, remaining: rotation.credits[next], round: rotation.round });
  }
}

export function publicRotation(rotation, residentId, admin) {
  const queue = rotation.queue.filter(id => !rotation.credits[id]);
  const projected = structuredClone(rotation);
  projected.queue.shift();
  return {
    round: rotation.round,
    revision: rotation.revision,
    queue,
    next: advance(projected),
    credits: rotation.credits[residentId] ?? 0,
    ...(admin && { order: rotation.order })
  };
}

export function updateRotation(source, command, actor, residentIds) {
  if (command.revision !== source.revision) {
    throw new AppError(409, "排班剛更新，請看最新順序再操作。");
  }

  const rotation = structuredClone(source);
  rotation.revision += 1;
  const event = { type: command.type, duty: command.duty, round: source.round, actor: actor.id };

  switch (command.type) {
    case "complete": {
      const assigned = rotation.queue.shift();
      const substituted = assigned !== actor.id;
      if (substituted) {
        rotation.credits[actor.id] = (rotation.credits[actor.id] ?? 0) + 1;
      }
      const skipped = [];
      const next = advance(rotation, skipped);
      Object.assign(event, {
        assigned, substituted, skipped,
        notification: { to: next, round: rotation.round, status: "pending" }
      });
      break;
    }
    case "swap": {
      const { first, second, agreed } = command;
      const firstIndex = rotation.queue.indexOf(first);
      const secondIndex = rotation.queue.indexOf(second);
      if (agreed !== true || first === second || firstIndex < 0 || secondIndex < 0
          || rotation.credits[first] || rotation.credits[second]) {
        throw new AppError(400, "請選擇本輪兩位待值日的室友，並確認雙方都同意。");
      }
      [rotation.queue[firstIndex], rotation.queue[secondIndex]] = [
        rotation.queue[secondIndex], rotation.queue[firstIndex]
      ];
      Object.assign(event, { first, second });
      break;
    }
    case "order": {
      if (!actor.admin) throw new AppError(403, "只有管理員可以設定預設順序。");
      const { order } = command;
      if (!Array.isArray(order) || order.length !== residentIds.length
          || new Set(order).size !== residentIds.length || !order.every(id => residentIds.includes(id))) {
        throw new AppError(400, "請將每位室友排入順序一次。");
      }
      if (rotation.order.every((id, index) => id === order[index])) {
        throw new AppError(400, "預設順序沒有變動。");
      }
      Object.assign(event, { before: rotation.order, after: order });
      rotation.order = [...order];
      break;
    }
    default:
      throw new AppError(400, "無法辨識這個操作。");
  }
  return { rotation, event };
}
