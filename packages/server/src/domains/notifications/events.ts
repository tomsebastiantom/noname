export const CommsEvents = {
  ENQUEUED: "comms.enqueued",
  SENT: "comms.sent",
  FAILED: "comms.failed",
  /**
   * A provider's delivery callback landed and was applied to the delivery row (delivered, bounced, failed, opened, …).
   *
   * It is one event with the normalized type in the payload rather than eight event names: the consumers of this signal
   * (currently the workflow `await` intake) decide which outcomes they care about, and adding an outcome the providers
   * already normalize must not need a new bus topic.
   */
  DELIVERY_OUTCOME: "comms.delivery.outcome",
} as const;
