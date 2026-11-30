// The limits on what a user or an agent may enter. The server enforces them
// and the web app checks them before it sends, so both read them here.

/** The longest keyword of a search, and the longest text a store or a page is looked up by. */
export const MAX_SEARCH_TEXT = 100;

/** How many creatives one keyword search reads, and one "Load more" after it. */
export const SEARCH_PAGE_SIZE = 30;

/** The longest name of an agent token. */
export const MAX_TOKEN_NAME_CHARACTERS = 100;

/** The highest daily credit limit of an agent token that may spend. */
export const MAX_DAILY_CREDIT_LIMIT = 1_000_000;

/** The longest time between two refreshes of a competitor: 30 days. */
export const MAX_REFRESH_INTERVAL_HOURS = 720;

/** A country is `ALL` or a two-letter code, in either case. */
export const COUNTRY_PATTERN = /^(?:all|[a-z]{2})$/i;
