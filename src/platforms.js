// clean: CSS that hides the site's menus once signed in (so the panel shows only the feed).
const PLATFORMS = {
  youtube: {
    label: 'Shorts',
    url: 'https://www.youtube.com/shorts',
    login: /accounts\.google\.com/,
    css: 'html,body,ytd-app,#content,ytd-page-manager,ytd-shorts{background:transparent!important}',
    clean: 'html{--ytd-toolbar-height:0px!important;--ytd-masthead-height:0px!important}#masthead-container,ytd-mini-guide-renderer,#guide{display:none!important}#page-manager{margin-top:0!important;margin-left:0!important}',
  },
  tiktok: {
    label: 'TikTok',
    url: 'https://www.tiktok.com/foryou',
    login: /tiktok\.com\/login/,
    css: 'html,body,#app,[class*="BaseBodyContainer"],[class*="DivMainContainer"],#column-list-container{background:transparent!important}',
    clean: '[class*="DivSideNavPlaceholderContainer"],[class*="DivSideNavContainer"]{display:none!important}',
  },
  instagram: {
    label: 'Reels',
    url: 'https://www.instagram.com/reels/',
    login: /instagram\.com\/accounts\/login/,
    css: 'html,body{background:transparent!important}',
    clean: '',
  },
  x: {
    label: 'X',
    url: 'https://x.com/home',
    login: /x\.com\/(i\/flow\/login|login|i\/jf\/onboarding)|x\.com\/?$/,
    css: 'html,body{background:transparent!important}[data-testid="cellInnerDiv"]:has([data-testid="placementTracking"] article){display:none!important}',
    clean: '[data-testid="sidebarColumn"]{display:none!important}',
  },
};

// For development: with FEED_TEST_URL set, a local fake feed opens instead of the real sites.
if (process.env.FEED_TEST_URL) {
  for (const id of Object.keys(PLATFORMS)) PLATFORMS[id].url = `${process.env.FEED_TEST_URL}/${id}`;
}

module.exports = PLATFORMS;
