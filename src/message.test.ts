import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildDraft, messageParts, replyRecipients } from './message.ts'

test('finds the body and keeps forwarded mail and files as attachments', () => {
  const parts = messageParts({
    type: 'multipart/mixed',
    childNodes: [
      {
        type: 'multipart/alternative',
        part: '1',
        childNodes: [
          { type: 'text/plain', part: '1.1' },
          { type: 'text/html', part: '1.2' },
        ],
      },
      {
        type: 'text/plain',
        part: '2',
        disposition: 'attachment',
        dispositionParameters: { filename: 'notes.txt' },
      },
      {
        type: 'message/rfc822',
        part: '3',
        childNodes: [{ type: 'text/plain', part: '3.1' }],
      },
    ],
  })
  assert.equal(parts.text?.part, '1.1')
  assert.equal(parts.html?.part, '1.2')
  assert.deepEqual(
    parts.attachments.map(({ part }) => part),
    ['2', '3'],
  )
})

test('drafts keep Bcc and cannot gain headers from the subject', async () => {
  const raw = String(
    await buildDraft({
      from: 'me@example.com',
      bcc: ['hidden@example.com'],
      subject: 'Hi\r\nX-Injected: yes',
      text: 'Hello',
    }),
  )
  assert.match(raw, /^Bcc: hidden@example\.com/m)
  assert.doesNotMatch(raw, /^X-Injected:/m)
})

test('replies go to the sender, and to others only when asked', () => {
  const me = 'me@example.com'
  const people = (...list: string[]) => list.map((address) => ({ address }))
  const received = {
    from: people('sam@example.com'),
    to: people('Me@Example.com', 'ana@example.com', 'ANA@example.com'),
    cc: people('sam@example.com', 'lee@example.com'),
  }
  assert.deepEqual(replyRecipients(received, me, false), {
    to: ['sam@example.com'],
    cc: [],
  })
  assert.deepEqual(replyRecipients(received, me, true), {
    to: ['sam@example.com', 'ana@example.com'],
    cc: ['lee@example.com'],
  })
  // A Reply-To pointing back at the owner must not pull in the other recipients.
  assert.deepEqual(
    replyRecipients({ ...received, replyTo: people(me) }, me, false).to,
    ['sam@example.com'],
  )
  assert.deepEqual(
    replyRecipients({ from: people(me), to: people('sam@example.com') }, me, false).to,
    ['sam@example.com'],
  )
})
