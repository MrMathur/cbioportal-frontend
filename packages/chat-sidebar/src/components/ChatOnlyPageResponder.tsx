import { FC, useEffect, useSyncExternalStore } from 'react';
import { useAui } from '@assistant-ui/react';
import { pageUpdatesEnabled } from '@/lib/guidanceFlags';
import { logGuidanceEvent } from '@/lib/guidanceLog';
import {
    getLatestChatOnlyStep,
    subscribeToChatOnlySteps,
} from '@/lib/chatOnlyPageSteps';

// The chat-only condition's counterpart of PageActionResponder: once the
// user's latest step on the page has settled, sends it to the chat ("On the
// page, I …") so the assistant answers it. Only once the conversation has
// started, so browsing before the first question stays quiet. Renders
// nothing.

// Quiet time after the last step, so a burst of clicks is reported once.
const SETTLE_MS = 4000;
// While a reply is still running, how often to check again.
const RETRY_MS = 2000;

export const ChatOnlyPageResponder: FC = () => {
    const aui = useAui();
    const step = useSyncExternalStore(
        subscribeToChatOnlySteps,
        getLatestChatOnlyStep
    );

    useEffect(() => {
        if (!pageUpdatesEnabled || !step) return;
        let timer: ReturnType<typeof setTimeout>;
        const attempt = () => {
            // A later step replaced this one: its own timer reports it.
            if (getLatestChatOnlyStep()?.id !== step.id) return;
            const state = aui.thread.getState();
            if (!state.messages.some(m => m.role === 'user')) return;
            if (state.isRunning) {
                timer = setTimeout(attempt, RETRY_MS);
                return;
            }
            // Only the tab the user is looking at reports its steps.
            if (document.hidden) return;
            aui.thread.append(step.text);
            logGuidanceEvent('page_update_sent', undefined, {
                move: step.kind,
                question: step.text,
                href: step.href,
            });
        };
        timer = setTimeout(attempt, SETTLE_MS);
        return () => clearTimeout(timer);
    }, [aui, step]);

    return null;
};
