// 兼容仍通过 reply 发布进度的业务处理器，保留原 invoke 事件字段。
export function toInvokeEvent(event) {
  return {
    ...event,
    reply: (channel, ...args) => event.sender.send(channel, ...args)
  }
}
