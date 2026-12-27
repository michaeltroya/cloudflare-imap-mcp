import { convert } from 'html-to-text'
import type { MessageEnvelopeObject, MessageStructureObject } from 'imapflow'
import MailComposer from 'nodemailer/lib/mail-composer'

export type Part = { part: string; filename?: string; type: string; size?: number }

/** Splits a message into its readable parts and its attachments. */
export function messageParts(root: MessageStructureObject) {
  const found: { text?: Part; html?: Part; attachments: Part[] } = {
    attachments: [],
  }
  const visit = (node: MessageStructureObject) => {
    // A forwarded message is an attachment, so its text is not this email's text.
    if (node.childNodes?.length && node.type !== 'message/rfc822')
      return node.childNodes.forEach(visit)
    const filename =
      node.dispositionParameters?.filename ?? node.parameters?.name
    const part = {
      part: node.part ?? '1',
      filename,
      type: node.type,
      size: node.size,
    }
    const body = node.disposition !== 'attachment' && !filename
    if (body && node.type === 'text/plain' && !found.text) found.text = part
    else if (body && node.type === 'text/html' && !found.html) found.html = part
    else found.attachments.push(part)
  }
  visit(root)
  return found
}

export const htmlToText = (html: string) =>
  convert(html, {
    wordwrap: false,
    // Emails nested deeper than this are broken or built to crash the reader.
    limits: { maxDepth: 200, maxChildNodes: 5000 },
    selectors: [
      { selector: 'img', format: 'skip' },
      { selector: 'a', options: { hideLinkHrefIfSameAsText: true } },
    ],
  })

/** Works out who a reply goes to. Never includes the mailbox owner. */
export function replyRecipients(
  envelope: MessageEnvelopeObject,
  self: string,
  replyAll: boolean,
) {
  const seen = new Set([self.toLowerCase()])
  const others = (list: MessageEnvelopeObject['from']) =>
    (list ?? []).flatMap(({ address }) => {
      if (!address || seen.has(address.toLowerCase())) return []
      seen.add(address.toLowerCase())
      return [address]
    })
  // Replying to an email you sent goes to its recipients, as mail apps do.
  const sentBySelf = envelope.from?.some(
    ({ address }) => address?.toLowerCase() === self.toLowerCase(),
  )
  const to = sentBySelf ? others(envelope.to) : others(envelope.replyTo)
  if (!sentBySelf && !to.length) to.push(...others(envelope.from))
  if (!sentBySelf && replyAll) to.push(...others(envelope.to))
  return { to, cc: replyAll ? others(envelope.cc) : [] }
}

export type DraftFields = {
  from: string
  to?: string[]
  cc?: string[]
  bcc?: string[]
  subject?: string
  text: string
  inReplyTo?: string
  references?: string
}

export function buildDraft(fields: DraftFields): Promise<Buffer> {
  const message = new MailComposer({
    ...fields,
    newline: 'win',
    disableFileAccess: true,
    disableUrlAccess: true,
  }).compile()
  // Without this the Bcc line is silently dropped from the saved draft.
  message.keepBcc = true
  return message.build()
}
