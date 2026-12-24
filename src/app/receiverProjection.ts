import { DISH_NAMESPACE } from '../domain/protocol';
import { INITIAL_RECEIVER_STATE, type ProbeRow } from '../domain/receiverState';
import {
    buildStatusMessage,
    deriveScreenView,
    deriveStatus,
    sameStatus,
    type ScreenView
} from '../domain/receiverView';
import { deepFreeze } from '../domain/report';
import { attempt, type ReceiverRuntime } from './receiverRuntime';

/**
 * Bring the probe rows on screen in line with the state: a fresh list clears
 * them, a longer one appends only its new rows.
 * @param rt - Receiver runtime.
 * @param previous - Rows already on screen.
 * @param rows - Rows the state holds.
 */
function applyRows(
    rt: ReceiverRuntime,
    previous: readonly ProbeRow[],
    rows: readonly ProbeRow[]
): void {
    if (rows === previous) {
        return;
    }

    if (rows.length === 0) {
        rt.renderer.clearRows();

        return;
    }

    for (const row of rows.slice(previous.length)) {
        rt.renderer.addRow(row.label, row.text);
    }
}

/**
 * Write the screen view, touching only what changed since the last write. The
 * screen is shown before its line is written: a live region is only read aloud
 * when its text changes while it is on the page.
 * @param rt - Receiver runtime.
 * @param view - Screen view derived from the state.
 */
function applyScreen(rt: ReceiverRuntime, view: ScreenView): void {
    const previous = rt.screenView;

    if (previous?.report !== view.report) {
        rt.renderer.setReport(view.report);
    }

    if (previous?.hidden !== view.hidden) {
        rt.renderer.setHidden(view.hidden);
    }

    if (previous?.status !== view.status) {
        rt.renderer.setStatus(view.status);
    }

    applyRows(
        rt,
        previous?.rows ?? INITIAL_RECEIVER_STATE.probeRows,
        view.rows
    );
    rt.screenView = view;
}

/**
 * Tell every sender when the status they would read has changed, and keep
 * the application state text on their Cast card in step with the screen.
 * @param rt - Receiver runtime.
 * @param view - Screen view derived from the state.
 */
function publishStatus(rt: ReceiverRuntime, view: ScreenView): void {
    const status = deriveStatus(rt.state);

    if (!sameStatus(rt.broadcastStatus, status)) {
        rt.broadcastStatus = status;
        attempt(() => {
            rt.castRuntime.broadcastCustomMessage(
                DISH_NAMESPACE,
                deepFreeze(buildStatusMessage(status, rt, null))
            );
        });
    }

    if (rt.applicationState !== view.status) {
        rt.applicationState = view.status;
        attempt(() => {
            rt.castRuntime.setApplicationState(view.status);
        });
    }
}

/**
 * Publish the state after a transition: one notify, from which the screen,
 * the senders' status and the Cast card are all rebuilt. Nothing is written
 * before start or after stop, and senders are told nothing until Cast is
 * ready to carry it.
 * @param rt - Receiver runtime.
 */
export function publish(rt: ReceiverRuntime): void {
    const { lifecycle } = rt.state;

    if (lifecycle === 'created' || lifecycle === 'stopped') {
        return;
    }

    const view = deriveScreenView(rt.state, rt.words);

    applyScreen(rt, view);

    if (lifecycle === 'ready') {
        publishStatus(rt, view);
    }
}
