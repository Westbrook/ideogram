/**
 * En Reve event consumption helpers preserving native editing drafts, IME composition,
 * and strict event-owner checks across nested/slotted controls.
 */

function directEventHost<Host extends HTMLElement>(
  event: Event,
  expectedType: 'en-change' | 'en-input',
): Host | undefined {
  if (event.type !== expectedType) return undefined;
  if (expectedType === 'en-change' && !event.cancelable) return undefined;
  const host = event.currentTarget as Host | null;
  return host && event.composedPath()[0] === host ? host : undefined;
}

/**
 * Observes an uncanceled `en-change` proposal in a microtask once all synchronous
 * listeners have settled and the control still holds the proposed value.
 */
export function observeAcceptedChange<Host extends HTMLElement, Value>(
  event: Event,
  readCurrent: (host: Host) => Value,
  onAccepted: (value: Value, host: Host) => void,
): void {
  const host = directEventHost<Host>(event, 'en-change');
  if (!host || event.defaultPrevented) return;
  const proposed = (event as CustomEvent<{ readonly proposed: Value }>).detail.proposed;
  if (!Object.is(readCurrent(host), proposed)) return;
  queueMicrotask(() => {
    if (!event.defaultPrevented && host.isConnected && Object.is(readCurrent(host), proposed)) {
      onAccepted(proposed, host);
    }
  });
}

/**
 * Observes live `en-input` drafts (when not actively IME-composing) so derived
 * Signal.Computed JSON previews and token budgets update smoothly during typing
 * without writing back `.value` onto the native input.
 */
export function observeLiveDraftInput<Host extends HTMLElement & { readonly value: string }>(
  event: Event,
  onDraft: (value: string, host: Host) => void,
): void {
  const host = directEventHost<Host>(event, 'en-input');
  if (!host) return;
  const detail = (event as CustomEvent<{ readonly value: string; readonly isComposing?: boolean }>)
    .detail;
  if (detail.isComposing) return;
  onDraft(detail.value, host);
}

/**
 * Synchronously accepts a hex color change on `en-color-field` per its contract,
 * writing the accepted value silently and forwarding normalized `#RRGGBB` to state.
 */
export function acceptColorFieldChange(event: Event, onAcceptedHex: (hex: string) => void): void {
  const host = directEventHost<HTMLElement & { value: string }>(event, 'en-change');
  if (!host || event.defaultPrevented) return;
  event.preventDefault();
  const next = host.value;
  host.value = next;
  onAcceptedHex(host.value.toUpperCase());
}
