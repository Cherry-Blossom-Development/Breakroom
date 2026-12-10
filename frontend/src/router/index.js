import { createRouter, createWebHistory } from 'vue-router'
import HomePage from '../views/HomePage.vue'
import { user } from '@/stores/user.js'
import { features } from '@/stores/features.js'
import { getVisitorId } from '@/utilities/visitorId.js'
import { exploreFeatures } from '@/data/exploreFeatures.js'
import { isGreywire, GREYWIRE_HOSTS } from '@/utilities/site.js'

// Prosaurus-owned hosts. Anything else is a connected custom domain — that visitor
// gets a dedicated minimal route table (see customDomainRoutes below) so their own
// domain stays in the address bar the whole time (no redirect to /store/:storeUrl).
const KNOWN_HOSTS = ['prosaurus.com', 'www.prosaurus.com', 'local.prosaurus.com', 'test.prosaurus.com', 'test.dev.prosaurus.com', 'dev.prosaurus.com', 'localhost', '127.0.0.1', ...GREYWIRE_HOSTS]
const isCustomDomain = typeof window !== 'undefined' && !KNOWN_HOSTS.includes(window.location.hostname)

const customDomainRoutes = [
  {
    path: '/',
    name: 'customDomainHome',
    component: () => import('../views/CustomDomainHome.vue'),
    meta: { bareLayout: true, customDomain: true },
  },
  {
    path: '/c/:collectionId',
    name: 'customDomainCollection',
    component: () => import('../views/PublicCollectionPage.vue'),
    meta: { bareLayout: true, customDomain: true },
  },
  {
    // Any other path on a custom domain still resolves to the storefront home.
    path: '/:pathMatch(.*)*',
    redirect: '/',
  },
]

//Admin views
import AdminLayout from '@/views/admin/AdminLayout.vue'
import AdminUsers from '@/views/admin/AdminUsers.vue'
import AdminPermissions from '@/views/admin/AdminPermissions.vue'
import AdminGroups from '@/views/admin/AdminGroups.vue'
import AdminBilling from '@/views/admin/AdminBilling.vue'
import AdminNotifications from '@/views/admin/AdminNotifications.vue'
import AdminSystemEmails from '@/views/admin/AdminSystemEmails.vue'
import AdminTestResults from '@/views/admin/AdminTestResults.vue'
import AdminFeatures from '@/views/admin/AdminFeatures.vue'
import AdminGames from '@/views/admin/AdminGames.vue'
import AdminGreywire from '@/views/admin/AdminGreywire.vue'
import AdminModeration from '@/views/admin/AdminModeration.vue'
import AdminImpersonate from '@/views/admin/AdminImpersonate.vue'

//Profile views
import ProfileLayout from '@/views/profile/ProfileLayout.vue'
import ProfilePage from '@/views/profile/ProfilePage.vue'
import BillingPage from '@/views/profile/ProfileBilling.vue'
import SettingsPage from '@/views/profile/ProfileSettings.vue'
import LegalPage from '@/views/profile/ProfileLegal.vue'

// Greywire community (community.greywirestudio.com) gets its own route table:
// only the music social features (chat, Sessions, friends, profile). Pages are
// shared with Prosaurus. Greywire is open to any full account (pedal owners get
// it free of limits); meta.requiresFullAccount sends guest accounts, which can't
// use it, to the claim page, which tells them to sign up (see the guard below).
const fullAccountOnly = { requiresAuth: true, requiresFullAccount: true }
const greywireRoutes = [
  {
    path: '/',
    name: 'greywireHome',
    component: () => import('../views/GreywireHomePage.vue'),
  },
  {
    path: '/claim',
    name: 'greywireClaim',
    component: () => import('../views/GreywireClaimPage.vue'),
    meta: { requiresAuth: true },
  },
  { path: '/login', name: 'login', component: () => import('../views/LoginPage.vue') },
  { path: '/signup', name: 'signup', component: () => import('../views/SignupPage.vue') },
  { path: '/verify', name: 'verify', component: () => import('../views/VerifyPage.vue') },
  { path: '/verify-alternate-email', name: 'verifyAlternateEmail', component: () => import('../views/VerifyAlternateEmailPage.vue') },
  { path: '/forgot-password', name: 'forgotPassword', component: () => import('../views/ForgotPasswordPage.vue') },
  { path: '/reset-password', name: 'resetPassword', component: () => import('../views/ResetPasswordPage.vue') },
  { path: '/eula', name: 'eula', component: () => import('../views/EulaPage.vue') },
  { path: '/terms', redirect: '/eula' },
  { path: '/privacy', name: 'privacy', component: () => import('../views/PrivacyPolicyPage.vue') },
  { path: '/chat', name: 'chat', component: () => import('../views/ChatPage.vue'), meta: fullAccountOnly },
  { path: '/sessions', name: 'sessions', component: () => import('../views/SessionsPage.vue'), meta: fullAccountOnly },
  {
    path: '/sessions/:id',
    name: 'publicSession',
    component: () => import('../views/PublicSessionPage.vue'),
    meta: { publicLayout: true }, // Share links work for anyone
  },
  { path: '/band-invite/:token', name: 'bandInvite', component: () => import('../views/BandInvitePage.vue') },
  // A band's public page, open to anyone (the apps' "View public page" opens it)
  {
    path: '/band/:bandUrl',
    name: 'publicBandPage',
    component: () => import('../views/PublicBandPage.vue'),
    meta: { publicLayout: true },
  },
  { path: '/friends', name: 'friends', component: () => import('../views/FriendsPage.vue'), meta: fullAccountOnly },
  // Profiles are members-only here, so they show inside the app, not publicly
  { path: '/user/:handle', name: 'publicProfile', component: () => import('../views/PublicProfilePage.vue'), meta: fullAccountOnly },
  {
    path: '/profile',
    name: 'profile',
    component: ProfileLayout,
    meta: fullAccountOnly,
    children: [
      { path: '', component: ProfilePage },
      { path: 'billing', component: BillingPage },
      { path: 'settings', component: SettingsPage },
      { path: 'legal', component: LegalPage }
    ]
  },
  { path: '/:pathMatch(.*)*', redirect: '/' },
]

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: isCustomDomain ? customDomainRoutes : isGreywire ? greywireRoutes : [
    {
      path: '/',
      name: 'home',
      component: HomePage,
    },
    {
      path: '/about',
      name: 'about',
      component: () => import('../views/AboutPage.vue'),
    },
    {
      path: '/explore',
      name: 'exploreHub',
      component: () => import('../views/ExploreHubPage.vue'),
      // No requiresAuth - public marketing hub
    },
    {
      path: '/explore/:featureKey',
      name: 'exploreFeature',
      component: () => import('../views/ExploreFeaturePage.vue'),
      // No requiresAuth - public marketing page per feature
    },
    {
      path: '/privacy',
      name: 'privacy',
      component: () => import('../views/PrivacyPolicyPage.vue'),
      // No requiresAuth - public page required for App Store compliance
    },
    {
      path: '/child-safety',
      name: 'childSafety',
      component: () => import('../views/ChildSafetyPage.vue'),
      // No requiresAuth - public page required for Play Store compliance
    },
    {
      path: '/eula',
      name: 'eula',
      component: () => import('../views/EulaPage.vue'),
      // No requiresAuth - public page
    },
    {
      path: '/terms',
      redirect: '/eula',
    },
    {
      path: '/breakroom',
      name: 'breakroom',
      component: () => import('../views/BreakroomPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/marketing',
      name: 'marketing',
      component: () => import('../views/MarketingPage.vue'),
      meta: { requiresAuth: true, requiresMarketing: true },
    },
    {
      path: '/admin',
      name: 'admin',
      component: AdminLayout,
      meta: { requiresAuth: true, requiresAdmin: true },
      children: [
        {path: 'users', component: AdminUsers},
        {path: 'permissions', component: AdminPermissions},
        {path: 'groups', component: AdminGroups},
        {path: 'notifications', component: AdminNotifications},
        {path: 'billing', component: AdminBilling},
        {path: 'system-emails', component: AdminSystemEmails},
        {path: 'test-results', component: AdminTestResults},
        {path: 'features', component: AdminFeatures},
        {path: 'games', component: AdminGames},
        {path: 'greywire', component: AdminGreywire},
        {path: 'moderation', component: AdminModeration},
        {path: 'impersonate', component: AdminImpersonate}
      ]
    },
    {
      path: '/profile',
      name: 'profile',
      component: ProfileLayout,
      meta: { requiresAuth: true },
      children: [
        { path: '', component: ProfilePage },
        { path: 'billing', component: BillingPage },
        { path: 'settings', component: SettingsPage },
        { path: 'legal', component: LegalPage }
      ]
    },
    {
      path: '/login',
      name: 'login',
      component: () => import('../views/LoginPage.vue'),
    },
    {
      path: '/signup',
      name: 'signup',
      component: () => import('../views/SignupPage.vue'),
    },
    {
      path: '/play',
      name: 'guestPlay',
      component: () => import('../views/GuestPlayPage.vue'),
      meta: { publicLayout: true }, // No requiresAuth - guest onboarding for Haulonaut
    },
    {
      path: '/verify',
      name: 'verify',
      component: () => import('../views/VerifyPage.vue'),
    },
    {
      path: '/verify-alternate-email',
      name: 'verifyAlternateEmail',
      component: () => import('../views/VerifyAlternateEmailPage.vue'),
    },
    {
      path: '/forgot-password',
      name: 'forgotPassword',
      component: () => import('../views/ForgotPasswordPage.vue'),
    },
    {
      path: '/reset-password',
      name: 'resetPassword',
      component: () => import('../views/ResetPasswordPage.vue'),
    },
    {
      path: '/welcome',
      name: 'welcome',
      component: () => import('../views/WelcomePage.vue'),
    },
    {
      path: '/blog',
      name: 'blog',
      component: () => import('../views/BlogPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/blog/view/:id',
      name: 'blogView',
      component: () => import('../views/BlogViewPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/b/:blogUrl',
      name: 'publicBlog',
      component: () => import('../views/PublicBlogPage.vue'),
      meta: { publicLayout: true }, // No requiresAuth - truly public, no app shell
    },
    {
      path: '/b/:blogUrl/:postId',
      name: 'publicBlogPost',
      component: () => import('../views/PublicBlogPage.vue'),
      meta: { publicLayout: true }, // No requiresAuth - truly public, no app shell
    },
    {
      path: '/chat',
      name: 'chat',
      component: () => import('../views/ChatPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/discover',
      name: 'discover',
      component: () => import('../views/DiscoverPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/games',
      name: 'games',
      component: () => import('../views/GamesPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/games/haulonaut/play/:characterId',
      name: 'haulonautPlay',
      component: () => import('../views/HaulonautPlayPage.vue'),
      meta: { requiresAuth: true, bareLayout: true },
    },
    {
      path: '/games/haulonaut/admin',
      name: 'haulonautAdmin',
      component: () => import('../views/HaulonautAdminPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/games/haulonaut/admin/universes/:instanceId/delete',
      name: 'haulonautDeleteUniverse',
      component: () => import('../views/HaulonautDeleteUniversePage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/friends',
      name: 'friends',
      component: () => import('../views/FriendsPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/projects',
      name: 'projects',
      component: () => import('../views/ProjectsPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      // Project workspace: App.vue swaps the main sidebar for the
      // workspace's own project menu on projectLayout routes.
      path: '/projects/:id',
      component: () => import('../views/ProjectWorkspacePage.vue'),
      meta: { requiresAuth: true, projectLayout: true },
      children: [
        { path: '', name: 'projectWorkspace', redirect: to => ({ name: 'projectKanban', params: to.params }) },
        {
          path: 'kanban',
          name: 'projectKanban',
          component: () => import('../views/ProjectPage.vue'),
          props: { embedded: true },
        },
        {
          path: 'backlog',
          name: 'projectWorkspaceBacklog',
          component: () => import('../views/ProjectPage.vue'),
          props: { embedded: true, view: 'backlog' },
        },
        {
          path: 'ticket/:ticketId',
          name: 'projectWorkspaceTicket',
          component: () => import('../views/TicketPage.vue'),
          props: { embedded: true },
        },
        {
          path: 'closed',
          name: 'projectWorkspaceClosed',
          component: () => import('../views/ProjectClosedTicketsPage.vue'),
          props: { embedded: true },
        },
        {
          path: 'gantt',
          name: 'projectGantt',
          component: () => import('../views/ProjectGanttPage.vue'),
        },
        {
          path: 'burndown',
          name: 'projectBurndown',
          component: () => import('../views/ProjectBurndownPage.vue'),
        },
        {
          path: 'settings',
          name: 'projectSettings',
          component: () => import('../views/ProjectSettingsPage.vue'),
        },
      ],
    },
    {
      path: '/user/:handle',
      name: 'publicProfile',
      component: () => import('../views/PublicProfilePage.vue'),
      meta: { publicLayout: true }, // No requiresAuth - truly public, no app shell
    },
    {
      path: '/about-company',
      name: 'aboutCompany',
      component: () => import('../views/AboutCompanyPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/employment',
      name: 'employment',
      component: () => import('../views/EmploymentPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/help-desk',
      name: 'helpDesk',
      component: () => import('../views/HelpDeskPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/company-portal',
      name: 'companyPortal',
      component: () => import('../views/CompanyPortalPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/company/:id',
      name: 'companyDetail',
      component: () => import('../views/CompanyDetailPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/project/:id',
      name: 'projectDetail',
      component: () => import('../views/ProjectPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/project/:id/backlog',
      name: 'projectBacklog',
      component: () => import('../views/ProjectPage.vue'),
      props: { view: 'backlog' },
      meta: { requiresAuth: true },
    },
    {
      path: '/project/:id/ticket/:ticketId',
      name: 'projectTicket',
      component: () => import('../views/TicketPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/project/:id/closed',
      name: 'projectClosedTickets',
      component: () => import('../views/ProjectClosedTicketsPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/tool-shed',
      name: 'toolShed',
      component: () => import('../views/ToolShedPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/lyrics',
      name: 'lyrics',
      component: () => import('../views/LyricsPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/sessions',
      name: 'sessions',
      component: () => import('../views/SessionsPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/sessions/:id',
      name: 'publicSession',
      component: () => import('../views/PublicSessionPage.vue'),
      meta: { publicLayout: true }, // No requiresAuth - anyone can view shared sessions
    },
    {
      path: '/band-invite/:token',
      name: 'bandInvite',
      component: () => import('../views/BandInvitePage.vue'),
    },
    {
      path: '/band/:bandUrl',
      name: 'publicBandPage',
      component: () => import('../views/PublicBandPage.vue'),
      meta: { publicLayout: true },
    },
    {
      path: '/band-setup/:id',
      name: 'bandPageSetup',
      component: () => import('../views/BandPageSetupPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/band-setup/:bandId/domain-setup',
      name: 'bandDomainSetup',
      component: () => import('../views/CustomDomainPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/kanban',
      name: 'kanban',
      component: () => import('../views/KanbanPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/art-gallery',
      name: 'artGallery',
      component: () => import('../views/ArtGalleryPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/collections',
      name: 'collections',
      component: () => import('../views/CollectionsPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/collections/:id',
      name: 'collectionDetail',
      component: () => import('../views/CollectionDetailPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/collections/storefront',
      name: 'collectionsStorefront',
      component: () => import('../views/StorefrontPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/store/:storeUrl',
      name: 'publicStore',
      component: () => import('../views/PublicStorePage.vue'),
      meta: { bareLayout: true },
    },
    {
      path: '/store/:storeUrl/c/:collectionId',
      name: 'publicCollection',
      component: () => import('../views/PublicCollectionPage.vue'),
      meta: { bareLayout: true },
    },
    {
      path: '/collections/domain-setup',
      name: 'collectionsDomainSetup',
      component: () => import('../views/CustomDomainPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/collections/payment-setup',
      name: 'collectionsPayment',
      component: () => import('../views/CollectionsPaymentPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/collections/shipping-setup',
      name: 'collectionsShipping',
      component: () => import('../views/CollectionsShippingPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/collections/orders',
      name: 'collectionsOrders',
      component: () => import('../views/CollectionsOrdersPage.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/g/:galleryUrl',
      name: 'publicGallery',
      component: () => import('../views/PublicGalleryPage.vue'),
      meta: { publicLayout: true },
    },
    {
      path: '/g/:galleryUrl/:artworkId',
      name: 'publicGalleryArtwork',
      component: () => import('../views/PublicGalleryPage.vue'),
      meta: { publicLayout: true },
    }
  ],
})

router.beforeEach(async (to, from, next) => {
  // Fetch user if not already loaded
  if (!user.username) {
    await user.fetchUser()
  }

  // Greywire community: signed-out visitors go to its home page, and guest
  // accounts go to the claim page (which tells them to sign up).
  if (isGreywire) {
    if (to.matched.some(record => record.meta.requiresAuth) && !user.username) {
      next({ name: 'greywireHome' })
    } else if (to.matched.some(record => record.meta.requiresFullAccount) && user.isGuest) {
      next({ name: 'greywireClaim' })
    } else if (to.name === 'greywireHome' && user.username) {
      next(user.isGuest ? { name: 'greywireClaim' } : { name: 'chat' })
    } else {
      next()
    }
    return
  }

  // Guests are game-only accounts — confine them to Haulonaut and a few
  // supporting pages. Everything else bounces to the Games hub.
  if (user.isGuest) {
    const guestAllowed = ['guestPlay', 'games', 'haulonautPlay', 'eula', 'login']
    if (!guestAllowed.includes(to.name)) {
      next({ name: 'games' })
    } else {
      next()
    }
    return
  }

  // Redirect logged-in users away from home page to breakroom
  if (to.name === 'home' && user.username) {
    next({ name: 'breakroom' })
    return
  }

  if (to.matched.some(record => record.meta.requiresAuth)) {
    if (!user.username) {
      // Not logged in, redirect to about page
      next({ name: 'about' })
    } else if (to.matched.some(record => record.meta.requiresAdmin)) {
      // Check for admin permission
      try {
        const res = await fetch('/api/auth/can/admin_access', {
          credentials: 'include'
        })
        const data = await res.json()
        if (data.has_permission) {
          next()
        } else {
          // Not an admin, redirect to breakroom
          next({ name: 'breakroom' })
        }
      } catch (err) {
        next({ name: 'breakroom' })
      }
    } else if (to.matched.some(record => record.meta.requiresMarketing)) {
      // Check for marketing permission
      try {
        const res = await fetch('/api/auth/can/marketing_access', {
          credentials: 'include'
        })
        const data = await res.json()
        if (data.has_permission) {
          next()
        } else {
          // Not granted marketing access, redirect to breakroom
          next({ name: 'breakroom' })
        }
      } catch (err) {
        next({ name: 'breakroom' })
      }
    } else {
      const requiredFeature = to.matched.map(record => record.meta.requiresFeature).find(Boolean)
      if (requiredFeature) {
        await features.load()
        if (features.has(requiredFeature)) {
          next()
        } else {
          // Not enrolled in this feature flag, redirect to breakroom
          next({ name: 'breakroom' })
        }
      } else {
        next()
      }
    }
  } else {
    next()
  }
})

// Feature-usage tracking. Route names map to one of the "major feature"
// keys the backend knows about (backend/routes/analytics.js FEATURES).
// Fired once per browser session per feature, mirroring how App.vue records
// one visit per session. Web-only for now -- Android/iOS get their own
// instrumentation later.
const FEATURE_ROUTES = {
  blog: ['blog', 'blogView'],
  chat: ['chat'],
  friends: ['friends'],
  lyrics: ['lyrics'],
  sessions: ['sessions'],
  art_gallery: ['artGallery'],
  artist_showcase: [
    'collections',
    'collectionDetail',
    'collectionsStorefront',
    'collectionsDomainSetup',
    'collectionsPayment',
    'collectionsShipping',
    'collectionsOrders',
  ],
  kanban: ['kanban'],
  tool_shed: ['toolShed'],
  company_portal: ['aboutCompany', 'employment', 'helpDesk', 'companyPortal', 'companyDetail', 'projectDetail', 'projects', 'projectKanban', 'projectWorkspaceBacklog', 'projectBacklog', 'projectWorkspaceClosed', 'projectGantt', 'projectBurndown', 'projectSettings', 'projectClosedTickets'],
  band_pages: ['bandPageSetup', 'bandDomainSetup'],
}

const ROUTE_NAME_TO_FEATURE = {}
for (const [feature, routeNames] of Object.entries(FEATURE_ROUTES)) {
  for (const routeName of routeNames) ROUTE_NAME_TO_FEATURE[routeName] = feature
}

function recordFeatureUsage(feature) {
  const sessionKey = `feature_logged_${feature}`
  if (sessionStorage.getItem(sessionKey)) return
  sessionStorage.setItem(sessionKey, '1')
  fetch('/api/analytics/feature', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ feature, visitorId: getVisitorId() }),
  }).catch(() => {})
}

router.afterEach((to) => {
  const feature = ROUTE_NAME_TO_FEATURE[to.name]
  if (feature) recordFeatureUsage(feature)
})

// Pre-signup marketing-page tracking (the public /explore pages). Separate
// from feature-usage tracking above -- this is anonymous visitor interest,
// only meaningful while logged out, feeding the "Unauthenticated Paths"
// section of the Marketing dashboard (backend/routes/analytics.js
// MARKETING_PAGES / POST /marketing-pageview).
function recordMarketingPageview(page) {
  const sessionKey = `marketing_pageview_logged_${page}`
  if (sessionStorage.getItem(sessionKey)) return
  sessionStorage.setItem(sessionKey, '1')
  fetch('/api/analytics/marketing-pageview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ page, visitorId: getVisitorId() }),
  }).catch(() => {})
}

router.afterEach((to) => {
  if (user.username) return // only tracking pre-signup interest here
  if (to.name === 'exploreHub') {
    recordMarketingPageview('explore_hub')
  } else if (to.name === 'exploreFeature' && exploreFeatures[to.params.featureKey]) {
    recordMarketingPageview(`explore_${to.params.featureKey}`)
  }
})

export default router
