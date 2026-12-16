<template>
  <section class="privacy-page page-container">
    <h1>Privacy Policy</h1>
    <p class="app-subtitle">{{ isGreywire ? 'Greywire Studio community — community.greywirestudio.com' : 'Prosaurus — Mobile Application' }}</p>
    <p class="effective-date">Effective Date: {{ isGreywire ? 'December 11, 2026' : 'December 16, 2026' }}</p>

    <p v-if="isGreywire" class="intro">
      This Privacy Policy describes how Cherry Blossom Development LLC ("we," "us," or "our"),
      based in Spokane, Washington, collects, uses, and protects your information when you use
      the <strong>Greywire Studio community</strong> at community.greywirestudio.com (the "Community").
      By using the Community, you agree to the practices described in this policy.
    </p>
    <p v-else class="intro">
      This Privacy Policy describes how Cherry Blossom Development LLC ("we," "us," or "our"),
      based in Spokane, Washington, collects, uses, and protects your information when you use
      the <strong>Prosaurus</strong> mobile application (the "App"), available on iOS and Android. By using the App, you agree to
      the practices described in this policy.
    </p>

    <div class="section">
      <h2>1. Age Requirement</h2>
      <p>
        {{ isGreywire ? 'The Community' : 'The Prosaurus App' }} is intended for use by adults only. You must be at least
        <strong>18 years of age</strong> to create an account or use this {{ app }}. We do not
        knowingly collect personal information from anyone under the age of 18. If we become
        aware that a user under 18 has provided us with personal information, we will promptly
        delete that account and its associated data. If you believe a minor has registered,
        please contact us at the address listed below.
      </p>
    </div>

    <div class="section">
      <h2>2. Information We Collect</h2>
      <p>We collect information you provide directly, as well as certain information automatically:</p>

      <h3>Information You Provide</h3>
      <ul>
        <li><strong>Account Information:</strong> Username, email address, and password when you register.</li>
        <li><strong>Profile Information:</strong> Display name, profile photo, bio, and any other details you choose to add to your profile.</li>
        <template v-if="isGreywire">
          <li><strong>User Content:</strong> Chat messages, recordings, band pages, setlists, songs and lyrics, comments, ratings, and other content you create or share within the Community.</li>
          <li><strong>Pedal Information:</strong> The serial number and model of any Greywire pedal you claim, and when you claimed it.</li>
          <li><strong>Payment Information:</strong> Greywire membership is free, and we collect no payment details for it. If you subscribe (one subscription covers Greywire and Prosaurus), billing details are processed by our payment provider or app store. We do not store full payment card numbers on our servers.</li>
        </template>
        <template v-else>
          <li><strong>User Content:</strong> Posts, blog entries, artwork, comments, messages, and other content you create or share within the App.</li>
          <li><strong>Payment Information:</strong> Billing details processed through our payment provider for subscription fees. We do not store full payment card numbers on our servers.</li>
        </template>
        <li><strong>Communications:</strong> Any information you send us via email or support requests.</li>
      </ul>

      <h3>Information Collected Automatically</h3>
      <ul>
        <li v-if="isGreywire"><strong>Browser Information:</strong> Browser type, operating system, and device type.</li>
        <li v-else><strong>Device Information:</strong> Device type, operating system version, and unique device identifiers.</li>
        <li><strong>Usage Data:</strong> Features accessed, content viewed, and interactions within the {{ app }}.</li>
        <li><strong>Log Data:</strong> IP address, access times, and error reports to help us diagnose and fix technical issues.</li>
        <li><strong>Authentication Tokens:</strong> Session tokens stored securely to keep you logged in.</li>
      </ul>
    </div>

    <div class="section">
      <h2>3. How We Use Your Information</h2>
      <p>We use the information we collect to:</p>
      <ul>
        <li>Provide, operate, and improve the {{ app }} and its features.</li>
        <li>Authenticate your identity and maintain the security of your account.</li>
        <li v-if="isGreywire">Check pedal serial claims and manage memberships.</li>
        <li v-else>Process subscription payments and manage your billing.</li>
        <li>Send you service-related notifications (e.g., account verification, password resets, friend activity).</li>
        <li>Respond to your support requests and communications.</li>
        <li>Monitor and enforce our Terms of Service, including age restrictions.</li>
        <li>Detect and prevent fraud, abuse, or other harmful activity.</li>
        <li>Analyze usage trends to improve the user experience.</li>
      </ul>
      <p>
        We do <strong>not</strong> sell your personal information to third parties. We do not use your
        data for behavioral advertising or share it with advertisers.
      </p>
    </div>

    <div class="section">
      <h2>4. How We Share Your Information</h2>
      <p>We may share your information only in the following limited circumstances:</p>
      <ul>
        <li v-if="isGreywire">
          <strong>With Other Users:</strong> Your username and profile are visible to other Greywire users. Recordings
          you share with a public link can be heard by anyone who has the link.
        </li>
        <li v-if="isGreywire">
          <strong>With Prosaurus:</strong> Your account is shared with Prosaurus (prosaurus.com), another service
          run by Cherry Blossom Development LLC. Your profile, friends, direct messages, and Lyric Lab songs and
          lyrics are the same on both sites. Chat rooms, recordings, and bands stay on the site where they were created.
        </li>
        <li v-else>
          <strong>With Other Users:</strong> Content you post publicly (such as blog posts or gallery artwork
          shared via a public link) is visible to others as you intend. Your username and profile are visible
          to other registered users within the App.
        </li>
        <li v-else>
          <strong>With Greywire Studio:</strong> Your account is shared with the Greywire Studio community
          (community.greywirestudio.com), another service run by Cherry Blossom Development LLC. Your profile,
          friends, direct messages, and Lyric Lab songs and lyrics are the same on both sites. Chat rooms,
          recordings, and bands stay on the site where they were created.
        </li>
        <li>
          <strong>Service Providers:</strong> We work with trusted third-party vendors who assist us in
          operating the {{ app }} (e.g., payment processing, cloud hosting, email delivery). These providers
          are contractually obligated to protect your information and may not use it for their own purposes.
        </li>
        <li>
          <strong>Legal Requirements:</strong> We may disclose your information if required to do so by
          law, court order, or governmental authority, or when we believe disclosure is necessary to
          protect the rights or safety of our users or the public.
        </li>
        <li>
          <strong>Business Transfers:</strong> In the event of a merger, acquisition, or sale of company
          assets, your information may be transferred as part of that transaction. We will notify you of
          any such change.
        </li>
      </ul>
    </div>

    <div class="section">
      <h2>5. Data Retention</h2>
      <p>
        We retain your personal information for as long as your account is active or as needed to provide
        you with services. If you delete your account, we will delete or anonymize your personal data within
        a reasonable period, except where we are required to retain it for legal or legitimate business
        purposes (such as resolving disputes or complying with legal obligations).
      </p>
      <p>
        Content you have shared that other users have interacted with (such as comments on a post) may
        remain in a modified form after account deletion to preserve the integrity of those interactions.
      </p>
    </div>

    <div class="section">
      <h2>6. Data Security</h2>
      <p>
        We take reasonable technical and organizational measures to protect your information from
        unauthorized access, loss, or misuse. These measures include encrypted connections (HTTPS/TLS),
        secure password hashing, and access controls on our servers. However, no method of transmission
        over the internet or electronic storage is completely secure, and we cannot guarantee absolute security.
      </p>
      <p>
        You are responsible for keeping your password confidential. Do not share your login credentials
        with anyone.
      </p>
    </div>

    <div class="section">
      <h2>7. Your Rights and Choices</h2>
      <p>You have the following rights regarding your personal information:</p>
      <ul>
        <li><strong>Access:</strong> You may request a copy of the personal information we hold about you.</li>
        <li><strong>Correction:</strong> You may update or correct inaccurate information through your account settings.</li>
        <li><strong>Deletion:</strong> You may request that we delete your account and associated personal data.</li>
        <li><strong>Portability:</strong> You may request an export of your data in a commonly used format.</li>
        <li><strong>Opt-Out of Notifications:</strong> You can manage notification preferences within the {{ app }} settings.</li>
      </ul>
      <p>
        To exercise any of these rights, please contact us at the address listed in Section 10.
        We will respond to your request within a reasonable timeframe.
      </p>
    </div>

    <div class="section">
      <h2>8. Third-Party Links and Services</h2>
      <p>
        The {{ app }} may contain links to external websites or services not operated by us. We are not
        responsible for the privacy practices of those third parties. We encourage you to review
        the privacy policies of any external services you access.
      </p>
    </div>

    <div class="section">
      <h2>9. Changes to This Policy</h2>
      <p>
        We may update this Privacy Policy from time to time to reflect changes in our practices or
        legal requirements. When we make material changes, we will update the effective date at the
        top of this page and, where appropriate, notify you through the {{ app }} or via email. Your
        continued use of the {{ app }} after any changes constitutes your acceptance of the updated policy.
      </p>
    </div>

    <div class="section">
      <h2>10. Contact Us</h2>
      <p>
        If you have questions, concerns, or requests regarding this Privacy Policy or your personal
        data, please contact us:
      </p>
      <address>
        <strong>Cherry Blossom Development LLC</strong><br />
        Spokane, Washington<br />
        United States<br />
        <a href="mailto:privacy@cherryblossomdevelopment.com">privacy@cherryblossomdevelopment.com</a>
      </address>
    </div>
  </section>
</template>

<script setup>
import { isGreywire } from '@/utilities/site.js'

// What the policy calls the service: the Prosaurus mobile app or the Greywire community site
const app = isGreywire ? 'Community' : 'App'
</script>

<style scoped>
.privacy-page {
  max-width: 760px;
  margin: 50px auto;
  padding: 0 20px 60px;
  font-family: system-ui, sans-serif;
  color: var(--color-text);
  line-height: 1.7;
}

h1 {
  font-size: 2.2rem;
  margin-bottom: 0.2em;
  text-align: center;
  color: var(--color-link);
}

.app-subtitle {
  text-align: center;
  font-size: 1.1rem;
  color: var(--color-text-secondary);
  margin: 0 0 0.25rem;
}

.effective-date {
  text-align: center;
  font-size: 0.9rem;
  color: var(--color-text-secondary);
  margin: 0 0 2rem;
}

.intro {
  font-size: 1rem;
  color: var(--color-text-secondary);
  margin-bottom: 2rem;
  padding: 1rem 1.25rem;
  border-left: 3px solid var(--color-accent, var(--color-link));
  background: var(--color-background-soft, rgba(0,0,0,0.03));
  border-radius: 0 6px 6px 0;
}

.section {
  margin-top: 2.2rem;
}

.section h2 {
  font-size: 1.35rem;
  color: var(--color-text);
  margin-bottom: 0.6rem;
  padding-bottom: 0.3rem;
  border-bottom: 1px solid var(--color-border);
}

.section h3 {
  font-size: 1.05rem;
  color: var(--color-text);
  margin: 1rem 0 0.4rem;
}

.section p {
  color: var(--color-text-secondary);
  margin: 0.5rem 0;
}

.section ul {
  color: var(--color-text-secondary);
  padding-left: 1.5rem;
  margin: 0.5rem 0;
}

.section ul li {
  margin-bottom: 0.45rem;
}

address {
  font-style: normal;
  line-height: 1.9;
  color: var(--color-text-secondary);
  margin-top: 0.75rem;
}

address a {
  color: var(--color-link);
  text-decoration: none;
}

address a:hover {
  text-decoration: underline;
}
</style>
