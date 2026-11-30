import { z } from 'zod';

// The APP_SECRET value that .env.example ships with. Anyone can read it, so a
// server must never run on it.
const EXAMPLE_APP_SECRET = 'replace-me-with-a-long-random-string';

/** Mail settings. All five are set, or the group is absent. */
export interface MailSettings {
  SMTP_HOST: string;
  SMTP_PORT: number;
  SMTP_USER: string;
  SMTP_PASSWORD: string;
  MAIL_FROM: string;
}

/** Billing settings. All four are set, or the group is absent. */
export interface BillingSettings {
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  STRIPE_PORTAL_CONFIGURATION_ID?: string;
  /** The parsed JSON of the setting. Its shape is not checked here. */
  BILLING_TIERS: unknown;
  OPERATOR_EMAIL: string;
}

/** The validated settings, under the names of the environment variables. */
export interface Env {
  APP_MODE: 'selfhost' | 'hosted';
  APP_SECRET: string;
  /** The public address of the app. Build links from this, never from a request. */
  APP_URL: string;
  PORT: number;
  DATA_DIR: string;
  TRUSTED_CLIENT_ADDRESS_HEADER: string | undefined;
  VEXQO_API_URL: string;
  VEXQO_API_KEY: string | undefined;
  MEDIA_MAX_BYTES: number;
  MEDIA_MIN_FREE_BYTES: number;
  USAGE_RATE_MICROS_PER_CREDIT: number;
  mail: MailSettings | undefined;
  billing: BillingSettings | undefined;
}

/** One or more settings are missing or wrong. The message names each one. */
export class EnvError extends Error {
  constructor(problems: string[]) {
    super(`Invalid settings:\n${problems.map((problem) => `  ${problem}.`).join('\n')}`);
    this.name = 'EnvError';
  }
}

// Each message below continues a sentence that starts with the setting's name.
const wholeNumber = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  z.coerce
    .number({ error: 'must be a number' })
    .int({ error: 'must be a whole number' })
    .min(min, { error: `must be at least ${min}` })
    .max(max, { error: `must be at most ${max}` });

const httpUrl = z.url({ protocol: /^https?$/, error: 'must be an http or https address' });

const schema = z.object({
  APP_MODE: z.enum(['selfhost', 'hosted'], { error: 'must be selfhost or hosted' }).default('selfhost'),
  APP_SECRET: z
    .string({ error: 'is required. Set it to a random string of at least 32 characters' })
    .min(32, { error: 'must be at least 32 characters' })
    .refine((value) => value !== EXAMPLE_APP_SECRET, {
      error: 'is the example value from .env.example. Set it to a random string of your own',
    }),
  APP_URL: httpUrl.optional(),
  PORT: wholeNumber(1, 65535).default(3000),
  DATA_DIR: z.string().default('./data'),
  TRUSTED_CLIENT_ADDRESS_HEADER: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/, { error: 'must be a header name, such as X-Forwarded-For' })
    .optional(),
  VEXQO_API_URL: httpUrl.default('https://api.vexqo.dev'),
  VEXQO_API_KEY: z.string().optional(),
  MEDIA_MAX_BYTES: wholeNumber(1).default(26214400),
  MEDIA_MIN_FREE_BYTES: wholeNumber(0).default(1073741824),
  USAGE_RATE_MICROS_PER_CREDIT: wholeNumber(0).default(3136),

  SMTP_HOST: z.string().optional(),
  SMTP_PORT: wholeNumber(1, 65535).optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  MAIL_FROM: z.string().optional(),

  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_PORTAL_CONFIGURATION_ID: z.string().startsWith('bpc_', { error: 'must start with bpc_' }).optional(),
  BILLING_TIERS: z.string().optional(),
  OPERATOR_EMAIL: z.email({ error: 'must be an email address' }).optional(),
});

/**
 * Returns the group when every member is set and undefined when none is. A
 * group that is partly set adds one problem for each missing member.
 */
function completeGroup<T extends Record<string, unknown>>(
  label: string,
  members: T,
  problems: string[],
): { [K in keyof T]: NonNullable<T[K]> } | undefined {
  const names = Object.keys(members);
  const missing = names.filter((name) => members[name] === undefined);
  if (missing.length === names.length) return undefined;
  for (const name of missing) {
    problems.push(`${name} is required when any ${label} setting is set`);
  }
  if (missing.length > 0) return undefined;
  return members as { [K in keyof T]: NonNullable<T[K]> };
}

/**
 * Validates an environment and returns the settings. Takes the environment as
 * an argument, so a test can call it without touching `process.env`. Throws an
 * `EnvError` that names every setting that is missing or wrong.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  // An empty value counts as not set, so that `PORT=` in a .env file means the default.
  const set = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value.trim() !== ''),
  );

  const parsed = schema.safeParse(set);
  if (!parsed.success) {
    throw new EnvError(parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`));
  }

  const values = parsed.data;
  const problems: string[] = [];

  if (values.APP_MODE === 'hosted' && values.APP_URL === undefined) {
    problems.push('APP_URL is required when APP_MODE is hosted');
  }

  const mail = completeGroup(
    'mail',
    {
      SMTP_HOST: values.SMTP_HOST,
      SMTP_PORT: values.SMTP_PORT,
      SMTP_USER: values.SMTP_USER,
      SMTP_PASSWORD: values.SMTP_PASSWORD,
      MAIL_FROM: values.MAIL_FROM,
    },
    problems,
  );

  let tiers: unknown;
  if (values.BILLING_TIERS !== undefined) {
    try {
      tiers = JSON.parse(values.BILLING_TIERS);
    } catch {
      problems.push('BILLING_TIERS must be valid JSON');
    }
  }
  const billingKeys = completeGroup(
    'billing',
    {
      STRIPE_SECRET_KEY: values.STRIPE_SECRET_KEY,
      STRIPE_WEBHOOK_SECRET: values.STRIPE_WEBHOOK_SECRET,
      BILLING_TIERS: values.BILLING_TIERS,
      OPERATOR_EMAIL: values.OPERATOR_EMAIL,
    },
    problems,
  );

  if (problems.length > 0) throw new EnvError(problems);

  return {
    APP_MODE: values.APP_MODE,
    APP_SECRET: values.APP_SECRET,
    APP_URL: values.APP_URL ?? `http://localhost:${values.PORT}`,
    PORT: values.PORT,
    DATA_DIR: values.DATA_DIR,
    TRUSTED_CLIENT_ADDRESS_HEADER: values.TRUSTED_CLIENT_ADDRESS_HEADER,
    VEXQO_API_URL: values.VEXQO_API_URL,
    VEXQO_API_KEY: values.VEXQO_API_KEY,
    MEDIA_MAX_BYTES: values.MEDIA_MAX_BYTES,
    MEDIA_MIN_FREE_BYTES: values.MEDIA_MIN_FREE_BYTES,
    USAGE_RATE_MICROS_PER_CREDIT: values.USAGE_RATE_MICROS_PER_CREDIT,
    mail,
    billing: billingKeys && {
      ...billingKeys,
      BILLING_TIERS: tiers,
      ...(values.STRIPE_PORTAL_CONFIGURATION_ID && { STRIPE_PORTAL_CONFIGURATION_ID: values.STRIPE_PORTAL_CONFIGURATION_ID }),
    },
  };
}

/**
 * Reads the settings from the process environment. When one is missing or
 * wrong, prints a message that names it and exits.
 */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  try {
    return parseEnv(source);
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}
