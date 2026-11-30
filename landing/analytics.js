(function () {
  'use strict';
  const config = window.openEcomAnalytics || {};
  if (!config.projectToken || !config.apiHost || !config.siteHost
    || location.protocol !== 'https:' || location.hostname !== config.siteHost
    || navigator.doNotTrack === '1' || navigator.globalPrivacyControl === true) return;

  // Official asynchronous PostHog snippet. Calls queue while the SDK loads.
  // A blocked analytics request never delays a link or the landing-page demo.
  !function(t,e){var o,n,p,r;e.__SV||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split('.');2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}(p=t.createElement('script')).type='text/javascript',p.crossOrigin='anonymous',p.async=!0,p.src=s.api_host.replace('.i.posthog.com','-assets.i.posthog.com')+'/static/array.js',(r=t.getElementsByTagName('script')[0]).parentNode.insertBefore(p,r);var u=e;for(void 0!==a?u=e[a]=[]:a='posthog',u.people=u.people||[],o='init capture register register_once register_for_session unregister unregister_for_session getFeatureFlag getFeatureFlagResult isFeatureEnabled reloadFeatureFlags updateEarlyAccessFeatureEnrollment getEarlyAccessFeatures on onFeatureFlags onSessionId getSurveys getActiveMatchingSurveys renderSurvey canRenderSurvey getNextSurveyStep identify setPersonProperties group resetGroups setPersonPropertiesForFlags resetPersonPropertiesForFlags setGroupPropertiesForFlags resetGroupPropertiesForFlags reset get_distinct_id getGroups get_session_id get_session_replay_url alias set_config startSessionRecording stopSessionRecording sessionRecordingStarted captureException loadToolbar get_property getSessionProperty createPersonProfile opt_in_capturing opt_out_capturing has_opted_in_capturing has_opted_out_capturing clear_opt_in_out_capturing debug'.split(' '),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);

  const testTraffic = new URLSearchParams(location.search).get('analytics_test') === '1';
  function cleanUrl(value) {
    try { const url = new URL(value); return url.origin + url.pathname; }
    catch { return ''; }
  }
  window.posthog.init(config.projectToken, {
    api_host: config.apiHost,
    defaults: '2026-08-30',
    capture_pageview: true,
    capture_pageleave: true,
    autocapture: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_external_dependency_loading: true,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    capture_exceptions: false,
    capture_performance: false,
    rageclick: false,
    advanced_disable_flags: true,
    person_profiles: 'never',
    persistence_name: 'openecom_landing',
    disable_persistence: true,
    cross_subdomain_cookie: false,
    respect_dnt: true,
    before_send(event) {
      if (!['$pageview', '$pageleave', 'openecom_landing_cta_clicked'].includes(event.event)) return null;
      Object.assign(event.properties, { app: 'openecom', site_area: 'landing', analytics_test: testTraffic });
      // Keep attribution properties, but never send arbitrary URL query strings.
      for (const key of ['$current_url', '$referrer', '$initial_current_url', '$initial_referrer']) {
        if (event.properties[key]) event.properties[key] = cleanUrl(event.properties[key]);
      }
      return event;
    },
  });

  document.addEventListener('click', function (event) {
    const target = event.target instanceof Element ? event.target.closest('a, button') : null;
    if (!target) return;
    let cta = target.dataset.analyticsCta;
    if (!cta && target.matches('[data-hosted-link], #hosted-sign-in')) cta = 'hosted_login';
    if (!cta && target.matches('[data-repository-link]')) cta = 'github';
    if (!cta && target.matches('a[href="#get"]')) cta = 'self_host';
    if (!cta && target.matches('#copy-start')) cta = 'copy_install';
    if (!cta && target.matches('a[href="https://vexqo.dev"]')) cta = 'vexqo';
    if (!cta) return;
    const section = target.closest('section, header, footer');
    window.posthog.capture('openecom_landing_cta_clicked', {
      cta,
      placement: section?.id || section?.className || section?.tagName.toLowerCase() || 'page',
      ...(target.dataset.planName ? { plan_name: target.dataset.planName } : {}),
    });
  });
})();
