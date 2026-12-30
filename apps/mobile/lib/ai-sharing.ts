/**
 * What the app says when it asks to send data to the AI companies. Twin of
 * apps/web/src/lib/ai-sharing.ts. Keep it true to the privacy policy
 * (apps/web/src/app/(legal)/privacy) and to what the API sends (core/prompts.py).
 */

export const AI_SHARING = {
  title: 'Allow the AI assistant?',
  intro:
    'The assistant and the summary above your trips run on Groq, an outside AI company. If you allow it, we send Groq:',
  sent: [
    'What you type, and the recent conversation',
    'Your trips: names, routes, dates, prices, picked hotels and what you bought',
    'What the assistant looks up for you, and the date you joined',
  ],
  copies:
    'Langfuse, another outside company, keeps a copy with your account ID for about three weeks, so we can fix wrong answers. We never add your name or email address.',
  choice: 'If you say no, everything else still works. You can change your answer in Settings.',
  allow: 'Allow',
  refuse: "Don't allow",
  privacy: 'Read the privacy policy',
  offTitle: 'The assistant is off',
  offBody: 'Nothing goes to outside AI companies. Your trips, prices and alerts work as usual.',
  reconsider: 'Turn it on',
  saveFailed: "Couldn't save your answer",
  settingsTitle: 'AI assistant',
  settingsBody:
    'Lets the assistant and the summary above your trips send what you type and your trips to Groq, an outside AI company. Langfuse, another outside company, keeps a copy for about three weeks. When this is off, nothing is sent.',
} as const;

/** The end of the API's problem type when the assistant is used without a yes. */
export const AI_PERMISSION_NEEDED = 'ai-permission-needed';
