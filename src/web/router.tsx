// The pages of the web app and their addresses. A new page gets a route here
// and, when it belongs in the sidebar, an item in navigation.ts.
//
// The pages of the app sit under the layout `app`, which draws the sidebar.
// The pages a visitor signs in on sit under the layout `account`, which has
// none. Neither layout adds anything to an address.

import { createRootRoute, createRoute, createRouter, Link, Outlet } from '@tanstack/react-router';
import { AppShell } from './components/app-shell';
import { AuthCard, AuthShell } from './components/auth-page';
import { NotFoundPage } from './components/not-found';
import { buttonVariants } from './components/ui/button';
import { BillingPage, type CheckoutReturn } from './pages/billing';
import { COMPETITOR_VIEWS, CompetitorPage, type CompetitorView } from './pages/competitor';
import { DiscoverPage } from './pages/discover';
import { ResetPasswordPage } from './pages/reset-password';
import { SettingsPage } from './pages/settings';
import { SignInPage } from './pages/sign-in';
import { SignUpPage } from './pages/sign-up';
import { UsagePage } from './pages/usage';
import { WatchlistPage } from './pages/watchlist';

const rootRoute = createRootRoute({
  component: Outlet,
  notFoundComponent: () => (
    <AuthShell>
      <AuthCard title="No such page" helperText="This address leads to no page of the app.">
        <Link to="/" className={buttonVariants({ variant: 'outline', className: 'w-full' })}>
          Back to the watchlist
        </Link>
      </AuthCard>
    </AuthShell>
  ),
});

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  component: () => (
    <AppShell>
      <Outlet />
    </AppShell>
  ),
  notFoundComponent: NotFoundPage,
});

const watchlistRoute = createRoute({ getParentRoute: () => appRoute, path: '/', component: WatchlistPage });

// The id of a product in an address: letters, digits and hyphens, as the app gives its ids.
const PRODUCT_ID = /^[A-Za-z0-9-]{1,100}$/;

const competitorRoute = createRoute({
  getParentRoute: () => appRoute,
  // The digests link to this address, so it stays as it is.
  path: '/competitors/$competitorId',
  component: CompetitorPage,
  validateSearch: (search: Record<string, unknown>): { view?: CompetitorView; product?: string } => {
    const view = COMPETITOR_VIEWS.find((one) => one === search.view);
    // A product is opened over the list of products, so its id counts only there.
    if (view === 'products' && typeof search.product === 'string' && PRODUCT_ID.test(search.product)) {
      return { view, product: search.product };
    }
    // The timeline is the view of the plain address.
    return view && view !== 'timeline' ? { view } : {};
  },
});

const discoverRoute = createRoute({ getParentRoute: () => appRoute, path: '/discover', component: DiscoverPage });
const usageRoute = createRoute({ getParentRoute: () => appRoute, path: '/usage', component: UsagePage });
const settingsRoute = createRoute({ getParentRoute: () => appRoute, path: '/settings', component: SettingsPage });

const billingRoute = createRoute({
  getParentRoute: () => appRoute,
  // The payment provider sends the browser back to this address, with how the checkout ended.
  path: '/billing',
  component: BillingPage,
  validateSearch: (search: Record<string, unknown>): { checkout?: CheckoutReturn } =>
    search.checkout === 'success' || search.checkout === 'cancelled' ? { checkout: search.checkout } : {},
});

const accountRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'account',
  component: () => (
    <AuthShell>
      <Outlet />
    </AuthShell>
  ),
});

const signInRoute = createRoute({ getParentRoute: () => accountRoute, path: '/sign-in', component: SignInPage });
const signUpRoute = createRoute({ getParentRoute: () => accountRoute, path: '/sign-up', component: SignUpPage });
const resetPasswordRoute = createRoute({
  getParentRoute: () => accountRoute,
  // The reset mail links to this address with its token.
  path: '/reset-password',
  component: ResetPasswordPage,
  validateSearch: (search: Record<string, unknown>): { token?: string } =>
    typeof search.token === 'string' && search.token !== '' ? { token: search.token } : {},
});

const routeTree = rootRoute.addChildren([
  appRoute.addChildren([watchlistRoute, competitorRoute, discoverRoute, usageRoute, billingRoute, settingsRoute]),
  accountRoute.addChildren([signInRoute, signUpRoute, resetPasswordRoute]),
]);

export function createAppRouter() {
  return createRouter({ routeTree, defaultPreload: false });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
