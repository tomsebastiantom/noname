import type { AgentApprovalDecisionInput, AgentApprovalRequestDto } from "@noname/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type AgentTask,
  approveAgentTask,
  createAgentTask,
  decideAgentApprovalRequest,
  fetchAgentApprovalRequests,
  fetchAgentTaskById,
  fetchAgentTasksForLayout,
  fetchRegisteredAgents,
  parseOrchestrateOutput,
  type RegisteredAgent,
  rejectAgentTask,
} from "../../auth/agents";
import { useCursorPager } from "../../components/use-cursor-pager";
import type { CursorPageFetcher } from "../../lib/pagination";
import { runBrowserBackground } from "../../platform/browser-observability";
import {
  type AgentThreadEntry,
  agentThreadFromTasks,
  filterAgentTasksSince,
} from "../agent/agent-thread-from-tasks";
import { buildConversationHistory } from "../agent/build-conversation-history";
import type { AgentTargetField } from "../hooks/editor-session";

export type { AgentThreadEntry };

export function useEditorAgentPanel({
  enabled,
  layoutDocumentId,
  contentDocumentId,
  targetFieldKey,
  targetLocale,
  templateName,
  selectedComponentType,
  agentTargetField,
  chatClearedAt,
  onClearChat,
  onLayoutPatched,
  onLayoutReverted,
}: {
  enabled: boolean;
  layoutDocumentId: string | null;
  contentDocumentId: string | null;
  targetFieldKey?: string | null;
  targetLocale?: string | null;
  templateName: string;
  selectedComponentType: string | null;
  agentTargetField: AgentTargetField | null;
  chatClearedAt: string | null;
  onClearChat: () => void;
  onLayoutPatched?: () => void | Promise<void>;
  onLayoutReverted?: (spec: Record<string, unknown>) => void;
}) {
  const [agentId, setAgentId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [thread, setThread] = useState<AgentThreadEntry[]>([]);
  const [tasksById, setTasksById] = useState<Record<string, AgentTask>>({});
  const [reviewPending, setReviewPending] = useState(false);
  const [approvalDeciding, setApprovalDeciding] = useState(false);
  /** Pending/decided guarded effect requests per task, fetched while the run waits for a person. */
  const [approvalsByTask, setApprovalsByTask] = useState<Record<string, AgentApprovalRequestDto[]>>(
    {},
  );
  const [loadingThread, setLoadingThread] = useState(false);
  const threadScrollRef = useRef<HTMLDivElement | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const hydratedKeyRef = useRef<string | null>(null);
  const stickToBottomRef = useRef(true);
  const prevThreadLenRef = useRef(0);
  const liveScrollSignatureRef = useRef("");
  const layoutSyncedTaskIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!onLayoutPatched) return;
    for (const entry of thread) {
      const task = tasksById[entry.taskId];
      if (!task) continue;
      if (task.status !== "completed" && task.status !== "approved" && task.status !== "running") {
        continue;
      }
      const orchestrate = parseOrchestrateOutput(task.output);
      const patched =
        orchestrate?.steps.some(
          (step) => step.tool === "patchLayoutDraft" && step.status === "ok",
        ) ?? false;
      if (!patched) continue;
      if (layoutSyncedTaskIdsRef.current.has(task.id)) continue;
      layoutSyncedTaskIdsRef.current.add(task.id);
      void onLayoutPatched();
    }
  }, [thread, tasksById, onLayoutPatched]);

  const richTextTarget = agentTargetField?.fieldType === "richText" ? agentTargetField : null;
  const resolvedFieldKey = targetFieldKey ?? richTextTarget?.fieldKey ?? null;
  const resolvedLocale = targetLocale ?? richTextTarget?.locale ?? null;

  const activeTaskIds = useMemo(() => {
    return thread
      .map((entry) => tasksById[entry.taskId])
      .filter((task): task is AgentTask => Boolean(task))
      .filter(
        (task) =>
          task.status === "pending" ||
          task.status === "running" ||
          task.status === "awaiting_approval",
      )
      .map((task) => task.id);
  }, [thread, tasksById]);

  // The registry is a cursor page (max 100). The picker exposes Next/Previous so every agent is
  // reachable; it never pretends the first page is the complete registry.
  const agentQuery = useMemo(() => ({ enabled }), [enabled]);
  const fetchAgentPage = useCallback<CursorPageFetcher<RegisteredAgent, { enabled: boolean }>>(
    ({ query, cursor, limit, signal }) =>
      query.enabled
        ? fetchRegisteredAgents(limit ?? 100, cursor, {}, { signal })
        : Promise.resolve({ items: [], nextCursor: null }),
    [],
  );
  const { pager: agentPager, state: agentPageState } = useCursorPager<
    RegisteredAgent,
    { enabled: boolean }
  >({ query: agentQuery, limit: 100, fetchPage: fetchAgentPage });
  const agents = agentPageState.items as RegisteredAgent[];
  const loadingAgents = enabled && agentPageState.loading;

  useEffect(() => {
    if (!enabled) return;
    setAgentId((current) => {
      if (current) return current;
      return agentPageState.items.length === 1 ? agentPageState.items[0]!.id : current;
    });
  }, [enabled, agentPageState.items]);

  useEffect(() => {
    if (!agentPageState.error) return;
    setError(
      agentPageState.error instanceof Error
        ? agentPageState.error.message
        : String(agentPageState.error),
    );
  }, [agentPageState.error]);

  const scrollThreadToBottom = useCallback((behavior: ScrollBehavior) => {
    const el = threadScrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, []);

  useEffect(() => {
    const el = threadScrollRef.current;
    if (!el) return;
    const onScroll = () => {
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      stickToBottomRef.current = distanceFromBottom < 96;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (thread.length > prevThreadLenRef.current) {
      prevThreadLenRef.current = thread.length;
      scrollThreadToBottom("smooth");
      stickToBottomRef.current = true;
      return;
    }
    prevThreadLenRef.current = thread.length;
  }, [thread.length, scrollThreadToBottom]);

  useEffect(() => {
    if (activeTaskIds.length === 0) return;
    const lastEntry = thread[thread.length - 1];
    if (!lastEntry) return;
    const task = tasksById[lastEntry.taskId];
    if (!task) return;
    const signature = `${task.status}:${task.error ?? ""}:${JSON.stringify(task.output ?? null)}`;
    if (signature === liveScrollSignatureRef.current) return;
    liveScrollSignatureRef.current = signature;
    if (stickToBottomRef.current) {
      scrollThreadToBottom("auto");
    }
  }, [activeTaskIds.length, tasksById, thread, scrollThreadToBottom]);

  useEffect(() => {
    if (!enabled) {
      hydratedKeyRef.current = null;
      return;
    }
    if (!layoutDocumentId) {
      setThread([]);
      setTasksById({});
      setApprovalsByTask({});
      hydratedKeyRef.current = null;
      return;
    }
    const hydrateKey = `${layoutDocumentId}:${chatClearedAt ?? ""}`;
    if (hydratedKeyRef.current === hydrateKey) return;

    setThread([]);
    setTasksById({});
    setApprovalsByTask({});
    let cancelled = false;
    setLoadingThread(true);
    setError(null);
    void fetchAgentTasksForLayout(layoutDocumentId)
      .then((page) => {
        if (cancelled) return;
        const tasks = page.items;
        const visible = filterAgentTasksSince(tasks, chatClearedAt);
        const { thread: restored, tasksById: restoredTasks } = agentThreadFromTasks(visible);
        setThread(restored);
        setTasksById(restoredTasks);
        prevThreadLenRef.current = restored.length;
        liveScrollSignatureRef.current = "";
        const lastWithAgent = [...visible]
          .reverse()
          .find((task) => task.registeredAgentId)?.registeredAgentId;
        if (lastWithAgent) {
          setAgentId(lastWithAgent);
        }
        hydratedKeyRef.current = hydrateKey;
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingThread(false);
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, layoutDocumentId, chatClearedAt]);

  const refreshApprovals = useCallback(async (taskId: string) => {
    const requests = await fetchAgentApprovalRequests(taskId);
    setApprovalsByTask((current) => ({ ...current, [taskId]: requests }));
    return requests;
  }, []);

  const refreshTask = useCallback(
    async (taskId: string) => {
      const task = await fetchAgentTaskById(taskId);
      setTasksById((current) => ({ ...current, [taskId]: task }));
      if (task.status === "awaiting_approval") {
        await refreshApprovals(taskId).catch(() => undefined);
      } else {
        setApprovalsByTask((current) => {
          if (!(taskId in current)) return current;
          const next = { ...current };
          delete next[taskId];
          return next;
        });
      }
      return task;
    },
    [refreshApprovals],
  );

  useEffect(() => {
    if (activeTaskIds.length === 0) return;
    const timer = window.setInterval(() => {
      for (const taskId of activeTaskIds) {
        // Background polling: never parented to a user action trace.
        void runBrowserBackground(() => refreshTask(taskId)).catch(() => {
          // Polling errors surface on next manual refresh.
        });
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [activeTaskIds, refreshTask]);

  const submitPromptForText = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!layoutDocumentId || !agentId || !trimmed) return;
      setSubmitting(true);
      setError(null);
      try {
        const conversationHistory = buildConversationHistory(thread, tasksById);
        const task = await createAgentTask({
          type: "orchestrate",
          prompt: trimmed,
          registeredAgentId: agentId,
          input: {
            targetLayoutDocumentId: layoutDocumentId,
            ...(contentDocumentId ? { targetContentDocumentId: contentDocumentId } : {}),
            ...(resolvedFieldKey ? { targetFieldKey: resolvedFieldKey } : {}),
            ...(resolvedLocale ? { targetLocale: resolvedLocale } : {}),
            ...(conversationHistory.length > 0 ? { conversationHistory } : {}),
            pageContext: {
              ...(templateName ? { templateName } : {}),
              ...(selectedComponentType ? { componentType: selectedComponentType } : {}),
              ...(richTextTarget?.fieldLabel ? { fieldLabel: richTextTarget.fieldLabel } : {}),
            },
          },
        });
        const entry: AgentThreadEntry = {
          id: task.id,
          role: "user",
          content: trimmed,
          taskId: task.id,
          at: task.createdAt,
        };
        setThread((current) => [...current, entry]);
        setTasksById((current) => ({ ...current, [task.id]: task }));
        setPrompt("");
        void refreshTask(task.id).catch(() => {});
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSubmitting(false);
      }
    },
    [
      agentId,
      contentDocumentId,
      layoutDocumentId,
      refreshTask,
      resolvedFieldKey,
      resolvedLocale,
      selectedComponentType,
      templateName,
      thread,
      tasksById,
      richTextTarget?.fieldLabel,
    ],
  );

  const submitPrompt = useCallback(async () => {
    await submitPromptForText(prompt);
  }, [prompt, submitPromptForText]);

  const retryFailedTask = useCallback(
    async (taskId: string) => {
      const entry = thread.find((item) => item.taskId === taskId);
      if (!entry) return;
      await submitPromptForText(entry.content);
    },
    [submitPromptForText, thread],
  );

  const approveTask = useCallback(async (taskId: string) => {
    setReviewPending(true);
    setError(null);
    try {
      const task = await approveAgentTask(taskId);
      setTasksById((current) => ({ ...current, [taskId]: task }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setReviewPending(false);
    }
  }, []);

  const rejectTask = useCallback(
    async (taskId: string) => {
      setReviewPending(true);
      setError(null);
      try {
        const result = await rejectAgentTask(taskId);
        const { revertedLayouts, ...task } = result;
        setTasksById((current) => ({ ...current, [taskId]: task }));
        const reverted = revertedLayouts?.find((row) => row.layoutDocumentId === layoutDocumentId);
        if (reverted?.spec && onLayoutReverted) {
          onLayoutReverted(reverted.spec);
        }
        if (onLayoutPatched) {
          layoutSyncedTaskIdsRef.current.delete(taskId);
          await onLayoutPatched();
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setReviewPending(false);
      }
    },
    [layoutDocumentId, onLayoutPatched, onLayoutReverted],
  );

  /**
   * Decide a grouped guarded effect for a contextual run. The editor never widens the run: the server projects
   * `canDecide` per viewer and the hook only refreshes the task's actual state after the call.
   */
  const decideApproval = useCallback(
    async (taskId: string, requestId: string, input: AgentApprovalDecisionInput) => {
      setApprovalDeciding(true);
      setError(null);
      try {
        await decideAgentApprovalRequest(taskId, requestId, input);
        await refreshTask(taskId);
        await refreshApprovals(taskId).catch(() => undefined);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setApprovalDeciding(false);
      }
    },
    [refreshApprovals, refreshTask],
  );

  const clearChat = useCallback(() => {
    onClearChat();
    setThread([]);
    setTasksById({});
    setApprovalsByTask({});
    prevThreadLenRef.current = 0;
    liveScrollSignatureRef.current = "";
    stickToBottomRef.current = true;
  }, [onClearChat]);

  return {
    agents,
    loadingAgents,
    hasNextAgentsPage: agentPageState.nextCursor !== null,
    hasPreviousAgentsPage: agentPageState.previousCursors.length > 0,
    nextAgentsPage: () => {
      void agentPager.next();
    },
    previousAgentsPage: () => {
      void agentPager.previous();
    },
    agentId,
    setAgentId,
    prompt,
    setPrompt,
    submitting,
    error,
    loadingThread,
    thread,
    tasksById,
    submitPrompt,
    retryFailedTask,
    approveTask,
    rejectTask,
    reviewPending,
    approvalsByTask,
    decideApproval,
    approvalDeciding,
    threadScrollRef,
    threadEndRef,
    clearChat,
    canClearChat: thread.length > 0 && !submitting,
    richTextTarget,
    canSubmit: Boolean(layoutDocumentId && agentId && prompt.trim()),
  };
}
