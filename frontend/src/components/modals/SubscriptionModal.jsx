import React, { useState } from 'react'
import { useFormCheck } from '../../hooks/useFormCheck'
import { usePendingAction } from '../../hooks/usePendingAction'
import { ActionButton } from '../common/ActionButton'
import { Callout } from '../common/Callout'
import { CredentialField, useCredential } from '../common/CredentialField'
import { FieldError, fieldErrorProps } from '../common/FieldError'
import { Modal } from '../common/Modal'
import { IconPencil, IconPlus, IconTrash } from '../common/Icons'
import { ConfirmModal } from './ConfirmModal'
import { hostOf, OUTBOX_EVENTS } from '../../utils/notifications'

/** save_event_subscription()'s limit on a name. */
const NAME_MAX = 80

/**
 * One subscription: what the receiver is called, where its events are posted and which events it is
 * sent. The address is a `CredentialField`, as the webhook's is: the receiver issued it, so it is
 * written to the vault and never read back. Its host must be on the webhook's allowed hosts, so the
 * dialog says so while the address is typed, and Allow It adds the host when the dialog saves.
 * `save` and `remove` are the panel's, which toast. As the webhook's dialog, which this follows.
 */
export function SubscriptionModal({ subscription = null, allowedHosts = [], signingKeyIssued = true, save, remove, onClose }) {
  const [name, setName] = useState(() => subscription?.name || '')
  const [chosen, setChosen] = useState(() => new Set(subscription?.event_types || []))
  const [allowing, setAllowing] = useState(false)
  const [error, setError] = useState(null)
  const [removing, setRemoving] = useState(false)
  const [pending, run] = usePendingAction()
  // Written by the save below with the rest, so `write` is never called.
  const credential = useCredential({ stored: !!subscription, write: null, label: 'the subscription’s address' })

  const types = OUTBOX_EVENTS.map(e => e.type).filter(type => chosen.has(type))
  const typedHost = credential.typed ? hostOf(credential.value) : null
  const unlisted = typedHost && !allowedHosts.includes(typedHost) ? typedHost : null

  const before = new Set(subscription?.event_types || [])
  const check = useFormCheck({
    name: {
      id: 'subscription-name',
      missing: !name.trim() && 'Give the subscription a name',
      wrong: name.trim().length > NAME_MAX && `A name is at most ${NAME_MAX} characters`,
    },
    url: { id: 'subscription-url', missing: !subscription && !credential.typed && 'Give the address to post to' },
    events: { id: 'subscription-events', missing: types.length === 0 && 'Choose at least one event to send' },
  }, {
    unchanged: !!subscription && name.trim() === subscription.name && !credential.typed
      && types.length === before.size && types.every(t => before.has(t)),
  })

  const toggle = (type) => setChosen(current => {
    const next = new Set(current)
    if (next.has(type)) next.delete(type)
    else next.add(type)
    return next
  })

  const press = () => run(async () => {
    setError(null)
    try {
      await save({
        id: subscription?.id ?? null,
        name: name.trim(),
        eventTypes: types,
        url: credential.typed ? credential.value.trim() : null,
        allowHost: allowing && unlisted ? unlisted : null,
      })
    } catch (err) {
      // What was typed stays in the fields: the address cannot be fetched again.
      setError(err.message)
    }
  })

  return (
    <Modal
      title={subscription ? 'Edit Subscription' : 'Add Subscription'}
      subject={subscription?.name}
      icon={subscription ? <IconPencil size={18} /> : <IconPlus size={18} />}
      size="md"
      busy={pending}
      onClose={onClose}
      lead="Aber posts each event ticked here to this address as it happens, as a CloudEvents event signed with the webhook’s signing key. A failed post is tried again, as an alert’s is. A redirect is never followed."
      problem={check.problem}
      error={error}
      dismiss="Cancel"
      footer={(
        <>
          <ActionButton className="btn btn-primary" pending={pending} pendingLabel="Saving…" onClick={() => check.press(press)}>
            Save Subscription
          </ActionButton>
          {subscription && (
            <ActionButton className="btn btn-danger" disabled={pending} onClick={() => setRemoving(true)}>
              Remove Subscription
            </ActionButton>
          )}
        </>
      )}
    >
      {!signingKeyIssued && (
        <Callout tone="warning" data-testid="subscription-unsigned">
          No signing key is issued yet, so no event is sent. Events that happen before one is issued are
          never sent.
        </Callout>
      )}

      <div className="form-group">
        <label className="form-label" htmlFor="subscription-name">Name</label>
        <input
          id="subscription-name"
          className="form-control"
          value={name}
          onChange={e => setName(e.target.value)}
          disabled={pending}
          placeholder="ERP"
          autoComplete="off"
          {...fieldErrorProps(check.errors.name, 'subscription-name-error', 'subscription-name-hint')}
        />
        <p id="subscription-name-hint" className="form-hint">What the delivery log calls the receiver. Up to {NAME_MAX} characters.</p>
        <FieldError id="subscription-name-error" error={check.errors.name} />
      </div>

      <CredentialField
        id="subscription-url"
        credential={credential}
        label="Address"
        disabled={pending}
        error={check.errors.url}
        consequence="If the new one is wrong, the first sign is the next event failing, which Delivery Log in the toolbar shows."
      />
      {unlisted && !allowing && (
        <Callout tone="warning" data-testid="subscription-host-unlisted">
          <span className="mono">{unlisted}</span> is not one of the webhook’s allowed hosts, so every
          event to this address would be refused.{' '}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAllowing(true)} disabled={pending}>
            Allow It
          </button>
        </Callout>
      )}
      {unlisted && allowing && (
        <p className="form-hint" data-testid="subscription-host-allowed">
          <span className="mono">{unlisted}</span> is added to the webhook’s allowed hosts when you save.
        </p>
      )}

      <fieldset
        id="subscription-events"
        className="form-group fieldset-plain"
        disabled={pending}
        aria-describedby={check.errors.events ? 'subscription-events-error' : undefined}
      >
        <legend className="form-label">Events Sent</legend>
        <div className="subscription-events">
          {OUTBOX_EVENTS.map(event => (
            <label key={event.type} className="subscription-event">
              <input type="checkbox" checked={chosen.has(event.type)} onChange={() => toggle(event.type)} />
              <strong>{event.label}</strong>
              <span className="form-hint mono">aber.{event.type}</span>
            </label>
          ))}
        </div>
        <FieldError id="subscription-events-error" error={check.errors.events} />
      </fieldset>

      {/* Inside this dialog, so it opens over it and Escape closes it first. */}
      {removing && (
        <ConfirmModal
          title="Remove Subscription"
          subject={subscription.name}
          icon={<IconTrash size={18} />}
          message="Stop sending this receiver events, and drop what is waiting for it? Delivery Log keeps every row."
          confirmLabel="Remove Subscription"
          pendingLabel="Removing…"
          onConfirm={remove}
          onCancel={() => setRemoving(false)}
        />
      )}
    </Modal>
  )
}
