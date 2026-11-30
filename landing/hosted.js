(function () {
  'use strict';
  const settings = window.openEcomSite || {};
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  const appUrl = settings.appUrl || (local ? 'http://127.0.0.1:3001' : '');
  const status = document.getElementById('hosted-status');
  const plans = document.getElementById('hosted-plans');
  const hostedLinks = document.querySelectorAll('[data-hosted-link]');

  function webUrl(value) {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) ? url : null;
    } catch { return null; }
  }
  const repository = webUrl(settings.repositoryUrl);
  for (const link of document.querySelectorAll('[data-repository-link]')) {
    if (repository) link.href = repository.href;
    else {
      link.href = '#get';
      link.setAttribute('aria-label', 'Repository not published yet');
    }
  }
  if (repository) {
    const code = document.getElementById('start-code');
    code.textContent = code.textContent.replace('<repository>', repository.href);
  }
  const base = webUrl(appUrl);
  if (!base) return;
  const signup = new URL('/sign-up', base).href;
  const signin = new URL('/sign-in', base).href;
  for (const link of hostedLinks) link.href = signin;
  const signIn = document.getElementById('hosted-sign-in');
  signIn.href = signin;
  signIn.hidden = false;
  const money = (amount) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(amount);

  fetch(new URL('/api/plans', base), { credentials: 'omit', signal: AbortSignal.timeout(5000) })
    .then((response) => {
      if (!response.ok) throw new Error('Offers unavailable');
      return response.json();
    })
    .then((offer) => {
      if (!offer.available || !Array.isArray(offer.tiers) || !offer.tiers.length) {
        status.textContent = 'Explore the hosted app with sample data. Paid plans are being prepared.';
        return;
      }
      const cards = offer.tiers.map((tier) => {
        const card = document.createElement('article');
        card.className = 'plan-card';
        const name = document.createElement('h3');
        name.textContent = tier.name;
        const price = document.createElement('p');
        price.className = 'plan-price';
        price.textContent = `${money(tier.monthlyPriceCents / 100)} / month`;
        const allowance = document.createElement('p');
        allowance.textContent = `${money(tier.includedUsageMicros / 1000000)} of usage included each month.`;
        const link = document.createElement('a');
        link.className = 'button';
        link.href = signup;
        link.textContent = 'Get started';
        link.dataset.analyticsCta = 'hosted_plan';
        link.dataset.planName = tier.name;
        card.append(name, price, allowance, link);
        return card;
      });
      plans.replaceChildren(...cards);
      plans.hidden = false;
      status.textContent = local && !settings.appUrl
        ? 'Local hosted preview: sample data and simulated payments. No charges.'
        : 'Create an account to explore sample data. Subscribe when you are ready to track your own competitors.';
      document.getElementById('hosted-usage').hidden = false;
    })
    .catch(() => {
      status.textContent = local && !settings.appUrl
        ? 'The local hosted preview is offline. The interactive demo and self-hosting instructions are available below.'
        : 'Plans are temporarily unavailable. Please try again shortly.';
    });
})();
