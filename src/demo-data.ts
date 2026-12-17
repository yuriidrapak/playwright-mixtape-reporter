export type DemoScenario = 'passed' | 'failed';
export interface DemoCase {
    title: string;
    project: 'Chrome' | 'API' | 'Mobile';
    durationMs: number;
    outcome: 'passed' | 'failed' | 'flaky' | 'skipped';
}

// Synthetic booking journeys: no application, customer or payment data is used.
const catalog = [
    ['AUTH', 'Refresh an expired session before checkout', 'API', 1800],
    ['BOOK', 'Reserve the last available room for two guests', 'Chrome', 2300],
    ['XFER', 'Confirm an airport transfer with live availability', 'API', 2400],
    ['SEARCH', 'Filter seaside stays by dates and guest count', 'Chrome', 2900],
    ['SEARCH', 'Keep selected filters after sorting by price', 'Chrome', 1500],
    ['SEARCH', 'Show a helpful empty state for sold-out dates', 'Mobile', 2100],
    [
        'PAY',
        'Authorize a card payment with a 3-D Secure challenge',
        'Chrome',
        3600,
    ],
    ['PAY', 'Reject a duplicate payment without a second charge', 'API', 1300],
    ['PAY', 'Release the payment hold after a cancelled booking', 'API', 2700],
    ['GUEST', 'Save a guest profile with an accented surname', 'Chrome', 1700],
    [
        'GUEST',
        'Keep traveller details when returning from payment',
        'Mobile',
        3200,
    ],
    [
        'GUEST',
        'Require consent before saving contact preferences',
        'Chrome',
        1400,
    ],
    ['STOCK', 'Prevent two guests from reserving the final room', 'API', 3400],
    ['STOCK', 'Release reserved inventory when a cart expires', 'API', 2200],
    [
        'STOCK',
        'Refresh remaining seats after a transfer is booked',
        'Chrome',
        2800,
    ],
    ['MOBILE', 'Choose travel dates from the mobile calendar', 'Mobile', 2500],
    [
        'MOBILE',
        'Keep the booking summary visible during checkout',
        'Mobile',
        3300,
    ],
    ['MOBILE', 'Restore a saved trip after reopening the app', 'Mobile', 1900],
    ['PRICE', 'Apply a welcome discount before calculating tax', 'API', 1600],
    [
        'PRICE',
        'Keep the quoted total when switching currencies',
        'Chrome',
        3100,
    ],
    [
        'PRICE',
        'Explain why an expired promo code cannot be used',
        'Mobile',
        2000,
    ],
    [
        'CANCEL',
        'Preview the refund before confirming cancellation',
        'Chrome',
        3000,
    ],
    ['CANCEL', 'Return reserved seats after a free cancellation', 'API', 1800],
    ['CANCEL', 'Keep non-refundable booking terms visible', 'Mobile', 2600],
    [
        'ACCESS',
        'Complete guest details using only the keyboard',
        'Chrome',
        3500,
    ],
    ['ACCESS', 'Announce payment errors to a screen reader', 'Chrome', 2100],
    [
        'NOTIFY',
        'Send one confirmation email after payment settles',
        'API',
        1500,
    ],
    [
        'LOYALTY',
        'Redeem reward points without changing the tax total',
        'API',
        2300,
    ],
    ['LOYALTY', 'Restore reward points after a refunded stay', 'API', 2700],
    [
        'RECEIPT',
        'Download an invoice with the selected billing details',
        'Chrome',
        3200,
    ],
] as const;
const markets = ['EUR', 'GBP', 'USD', 'CAD', 'AUD', 'CHF', 'PLN'];

export function createDemoCases(
    workers: number,
    scenario: DemoScenario,
): DemoCase[] {
    if (!Number.isInteger(workers) || workers < 0 || workers > 64)
        throw new Error('--workers must be an integer between 0 and 64');
    if (scenario === 'failed' && workers < 2)
        throw new Error('--scenario=failed requires at least two workers');
    return Array.from({ length: workers * 3 }, (_, index) => {
        const [area, description, project, durationMs] =
            catalog[index % catalog.length]!;
        const cycle = Math.floor(index / catalog.length);
        const variant = cycle
            ? ` (${markets[(cycle - 1) % markets.length]})`
            : '';
        const last = index === workers * 3 - 1;
        return {
            title: `${last ? 'NOTIFY' : area}-${String(index + 101)} - ${last ? 'Send an SMS receipt when the provider is enabled' : description}${variant}`,
            project: last ? 'API' : project,
            durationMs: durationMs + cycle * 80,
            outcome: last
                ? 'skipped'
                : index === 0
                  ? 'flaky'
                  : index === 2 && scenario === 'failed'
                    ? 'failed'
                    : 'passed',
        };
    });
}
