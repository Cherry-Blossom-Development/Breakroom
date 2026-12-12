<script setup>
// My Pedals: where a signed-in user claims a Greywire pedal's serial to become
// a member (POST /api/greywire/claim), which lifts the free-tier limits, and
// moves pedals between accounts (backend/utilities/pedalTransfers.js): offer
// one of yours to a username, answer transfers waiting for you, or request a
// pedal someone else claimed. The router also sends guest accounts here, and
// the page tells them to sign up. A band invite token in ?bandInvite= is
// accepted once the claim goes through.
import { ref, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { user } from '@/stores/user.js'

const route = useRoute()
const router = useRouter()

const membership = ref(null)
const serial = ref('')
const claiming = ref(false)
const error = ref('')
const claimed = ref(null)
// The claim was refused because someone else holds the pedal: offer a request
const alreadyClaimed = ref(false)
const notice = ref('')

const transfers = ref({ waitingForYou: [], waitingForOthers: [] })
const transferError = ref('')
const busyTransfer = ref(null)
const offeringId = ref(null)
const offerHandle = ref('')
const offerError = ref('')

onMounted(async () => {
  try {
    const [m, t] = await Promise.all([
      fetch('/api/greywire/membership', { credentials: 'include' }),
      fetch('/api/greywire/transfers', { credentials: 'include' }),
    ])
    if (m.ok) membership.value = await m.json()
    if (t.ok) transfers.value = await t.json()
  } catch {
    // Non-fatal: the claim form still works
  }
})

async function post(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {})
  })
  return { res, data: await res.json().catch(() => ({})) }
}

// Ask the owner of a claimed pedal to move it to this account
async function requestTransfer() {
  claiming.value = true
  error.value = ''
  try {
    const { res, data } = await post('/api/greywire/transfers/request', { serial: serial.value })
    if (!res.ok) {
      error.value = data.message || 'Something went wrong. Please try again.'
      return
    }
    transfers.value = data.transfers
    alreadyClaimed.value = false
    serial.value = ''
    notice.value = data.message
  } catch {
    error.value = 'Something went wrong. Please try again.'
  } finally {
    claiming.value = false
  }
}

// accept, decline or cancel a pending transfer
async function answer(t, action) {
  if (action === 'accept' && t.youOwn &&
      !confirm(`Move your ${t.pedal.model} (${t.pedal.serial}) to @${t.otherHandle}? You lose its membership unless you hold another pedal.`)) return
  busyTransfer.value = t.id
  transferError.value = ''
  notice.value = ''
  try {
    const { res, data } = await post(`/api/greywire/transfers/${t.id}/${action}`)
    if (!res.ok) {
      transferError.value = data.message || 'Something went wrong. Please try again.'
      const again = await fetch('/api/greywire/transfers', { credentials: 'include' })
      if (again.ok) transfers.value = await again.json()
      return
    }
    membership.value = data.membership
    transfers.value = data.transfers
    notice.value = data.message
    window.dispatchEvent(new Event('greywire-transfers-changed'))
    if (action === 'accept' && !t.youOwn) await user.fetchUser()
  } catch {
    transferError.value = 'Something went wrong. Please try again.'
  } finally {
    busyTransfer.value = null
  }
}

function startOffer(p) {
  offeringId.value = p.id
  offerHandle.value = ''
  offerError.value = ''
}

async function sendOffer(p) {
  offerError.value = ''
  try {
    const { res, data } = await post(`/api/greywire/pedals/${p.id}/transfer`, { handle: offerHandle.value })
    if (!res.ok) {
      offerError.value = data.message || 'Something went wrong. Please try again.'
      return
    }
    transfers.value = data.transfers
    offeringId.value = null
    notice.value = data.message
  } catch {
    offerError.value = 'Something went wrong. Please try again.'
  }
}

// A pedal with a pending transfer can't be offered again until it's answered
function hasOpenTransfer(p) {
  return [...transfers.value.waitingForYou, ...transfers.value.waitingForOthers]
    .some(t => t.youOwn && t.pedal.id === p.id)
}

async function claim() {
  claiming.value = true
  error.value = ''
  notice.value = ''
  alreadyClaimed.value = false
  try {
    const { res, data } = await post('/api/greywire/claim', { serial: serial.value })
    if (!res.ok) {
      error.value = data.message || 'Something went wrong. Please try again.'
      alreadyClaimed.value = data.code === 'ALREADY_CLAIMED'
      return
    }
    membership.value = data.membership
    // Pedals come oldest claim first, so the newest is the one just claimed
    claimed.value = data.membership.pedals[data.membership.pedals.length - 1]
    serial.value = ''

    const bandInviteToken = route.query.bandInvite
    if (bandInviteToken) {
      try {
        await fetch(`/api/bands/invite/${bandInviteToken}/accept`, { method: 'POST', credentials: 'include' })
      } catch { /* non-critical: the invite stays open */ }
      setTimeout(() => enterCommunity('/sessions'), 1500)
    }
  } catch {
    error.value = 'Something went wrong. Please try again.'
  } finally {
    claiming.value = false
  }
}

// The user store learns about the new membership only on the way out, so the
// "You're in!" message stays up until the user moves on.
async function enterCommunity(path) {
  await user.fetchUser()
  router.push(path)
}

function formatDate(str) {
  return str ? new Date(str).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }) : ''
}
</script>

<template>
  <main class="claim-page">
    <div class="claim-card">
      <p class="claim-kicker">Greywire Community</p>

      <!-- Just claimed -->
      <template v-if="claimed">
        <h1>You're in!</h1>
        <p class="claim-lede">
          Your <strong>{{ claimed.model }}</strong> (serial <span class="serial">{{ claimed.serial }}</span>)
          is now registered to you, and membership is free for as long as you own it.
        </p>
        <p v-if="route.query.bandInvite" class="claim-lede">Joining your band…</p>
        <button v-else type="button" class="claim-btn" @click="enterCommunity('/chat')">Go to the community</button>
      </template>

      <!-- Guest accounts are game-only and can't hold pedals -->
      <template v-else-if="user.isGuest">
        <h1>Create a full account first</h1>
        <p class="claim-lede">Guest accounts can't claim pedals. Sign up for a full account, then come back here.</p>
        <RouterLink to="/signup" class="claim-btn">Sign up</RouterLink>
      </template>

      <template v-else>
        <h1 v-if="membership?.member">My pedals</h1>
        <h1 v-else>Claim your pedal</h1>

        <p v-if="!membership?.member" class="claim-lede">
          Every Greywire pedal comes with a free membership: no limits on recordings or bands,
          and no subscription, for as long as you own the pedal.
        </p>

        <p v-if="notice" class="claim-notice" role="status">{{ notice }}</p>

        <!-- Transfers waiting for this user's answer -->
        <section v-if="transfers.waitingForYou.length" class="claim-section">
          <h2>Waiting for you</h2>
          <div v-for="t in transfers.waitingForYou" :key="t.id" class="transfer">
            <p v-if="t.kind === 'offer'">
              <strong>@{{ t.otherHandle }}</strong> wants to transfer their <strong>{{ t.pedal.model }}</strong>
              (serial <span class="serial">{{ t.pedal.serial }}</span>) to you.
            </p>
            <p v-else>
              <strong>@{{ t.otherHandle }}</strong> asked for your <strong>{{ t.pedal.model }}</strong>
              (serial <span class="serial">{{ t.pedal.serial }}</span>). If you sold it or gave it away, approve.
              If you still have it, decline.
            </p>
            <div class="transfer-actions">
              <button type="button" class="claim-btn small" :disabled="busyTransfer === t.id" @click="answer(t, 'accept')">
                {{ t.kind === 'offer' ? 'Accept' : 'Approve' }}
              </button>
              <button type="button" class="ghost-btn" :disabled="busyTransfer === t.id" @click="answer(t, 'decline')">Decline</button>
            </div>
          </div>
        </section>

        <!-- Pedals the user holds, each of which can be offered to someone -->
        <section v-if="membership?.member" class="claim-section">
          <h2 v-if="transfers.waitingForYou.length">Your pedals</h2>
          <ul class="claim-pedals">
            <li v-for="p in membership.pedals" :key="p.id">
              <strong>{{ p.model }}</strong> (serial <span class="serial">{{ p.serial }}</span>), claimed {{ formatDate(p.claimedAt) }}
              <button v-if="!hasOpenTransfer(p) && offeringId !== p.id" type="button" class="link-btn" @click="startOffer(p)">Transfer</button>
              <form v-if="offeringId === p.id" class="offer-form" @submit.prevent="sendOffer(p)">
                <label :for="`offer-${p.id}`">Sold it or giving it away? Enter the new owner's username:</label>
                <div class="offer-row">
                  <input :id="`offer-${p.id}`" v-model="offerHandle" type="text" autocomplete="off" placeholder="username" maxlength="60" required />
                  <button type="submit" class="claim-btn small" :disabled="!offerHandle.trim()">Send</button>
                  <button type="button" class="ghost-btn" @click="offeringId = null">Cancel</button>
                </div>
                <p class="claim-hint">They accept it in the app or here. Once they do, the pedal and its membership are theirs.</p>
                <p v-if="offerError" class="claim-error" role="alert">{{ offerError }}</p>
              </form>
            </li>
            <li v-if="membership.grantedAt">Membership granted by Greywire Studio on {{ formatDate(membership.grantedAt) }}</li>
          </ul>
        </section>

        <!-- Transfers this user started -->
        <section v-if="transfers.waitingForOthers.length" class="claim-section">
          <h2>Waiting for others</h2>
          <div v-for="t in transfers.waitingForOthers" :key="t.id" class="transfer">
            <p v-if="t.kind === 'offer'">
              You offered your <strong>{{ t.pedal.model }}</strong> (serial <span class="serial">{{ t.pedal.serial }}</span>)
              to <strong>@{{ t.otherHandle }}</strong>.
            </p>
            <p v-else>
              You asked for the <strong>{{ t.pedal.model }}</strong> (serial <span class="serial">{{ t.pedal.serial }}</span>).
              We've asked its owner to approve; if they don't answer in 14 days, Greywire Studio will review it.
            </p>
            <div class="transfer-actions">
              <button type="button" class="ghost-btn" :disabled="busyTransfer === t.id" @click="answer(t, 'cancel')">Cancel</button>
            </div>
          </div>
        </section>
        <p v-if="transferError" class="claim-error" role="alert">{{ transferError }}</p>

        <h2 v-if="membership?.member" class="claim-subhead">Claim another pedal</h2>
        <form class="claim-form" @submit.prevent="claim">
          <label for="claim-serial">Pedal serial number</label>
          <input
            id="claim-serial"
            v-model="serial"
            type="text"
            autocomplete="off"
            spellcheck="false"
            placeholder="e.g. E4629C1B23456789"
            maxlength="40"
            required
            @input="alreadyClaimed = false"
          />
          <p class="claim-hint">16 characters: the digits 0 to 9 and the letters A to F. Spaces and dashes are fine.</p>
          <p v-if="error" class="claim-error" role="alert">{{ error }}</p>
          <button v-if="alreadyClaimed" type="button" class="claim-btn" :disabled="claiming" @click="requestTransfer">
            {{ claiming ? 'Sending…' : 'Request a transfer' }}
          </button>
          <button v-else type="submit" class="claim-btn" :disabled="claiming || !serial.trim()">
            {{ claiming ? 'Checking…' : 'Claim my pedal' }}
          </button>
        </form>

        <p class="claim-footnote">
          Bought a pedal second-hand and it's already claimed? Enter its serial: you can ask the owner to transfer it,
          and if they don't answer within 14 days, we'll review it.
        </p>
        <RouterLink to="/chat" class="claim-back">Back to the community</RouterLink>
      </template>
    </div>
  </main>
</template>

<style scoped>
.claim-page {
  padding: 48px 16px 64px;
}

.claim-card {
  max-width: 520px;
  margin: 0 auto;
  background: var(--color-background-card);
  border: 1px solid var(--color-border);
  border-top: 3px solid var(--color-accent);
  border-radius: 12px;
  padding: 32px;
  color: var(--color-text);
}

.claim-kicker {
  color: var(--color-link);
  text-transform: uppercase;
  letter-spacing: 0.15em;
  font-size: 0.75rem;
  margin: 0 0 8px;
}

.claim-card h1 {
  font-size: 1.6rem;
  font-weight: 700;
  line-height: 1.2;
  margin: 0 0 12px;
  color: var(--color-heading);
}

.claim-lede {
  color: var(--color-text-secondary);
  margin: 0 0 20px;
}

.claim-pedals {
  margin: 0 0 20px;
  padding-left: 20px;
  color: var(--color-text-secondary);
}

.serial {
  font-family: ui-monospace, Consolas, monospace;
  letter-spacing: 0.04em;
}

.claim-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 20px;
}

.claim-form label {
  font-weight: 600;
  font-size: 0.9rem;
}

.claim-form input {
  padding: 10px 12px;
  border: 1px solid var(--color-border-input);
  border-radius: 6px;
  background: var(--color-background-input);
  color: var(--color-text);
  font-family: ui-monospace, Consolas, monospace;
  font-size: 1.05rem;
  letter-spacing: 0.04em;
}

.claim-hint {
  margin: 0 0 8px;
  font-size: 0.85rem;
  color: var(--color-text-light);
}

.claim-error {
  margin: 0 0 8px;
  color: var(--color-error);
  font-size: 0.9rem;
}

.claim-btn {
  display: inline-block;
  align-self: flex-start;
  padding: 11px 24px;
  border: none;
  border-radius: 8px;
  background: var(--color-accent);
  color: #fff !important;
  font-size: 1rem;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
}

.claim-btn:hover:not(:disabled) {
  background: var(--color-accent-hover);
}

.claim-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.claim-section {
  margin: 0 0 20px;
}

.claim-section h2,
.claim-subhead {
  font-size: 1.05rem;
  font-weight: 600;
  margin: 0 0 10px;
  color: var(--color-heading);
}

.claim-notice {
  margin: 0 0 20px;
  padding: 10px 12px;
  border-left: 3px solid var(--color-accent);
  background: var(--color-background-input);
  border-radius: 4px;
}

.transfer {
  padding: 12px 0;
  border-top: 1px solid var(--color-border);
}

.transfer p {
  margin: 0 0 10px;
  color: var(--color-text-secondary);
}

.transfer-actions,
.offer-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.offer-form {
  margin: 10px 0 4px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.offer-form label {
  font-size: 0.9rem;
}

.offer-row input {
  flex: 1;
  min-width: 140px;
  padding: 8px 10px;
  border: 1px solid var(--color-border-input);
  border-radius: 6px;
  background: var(--color-background-input);
  color: var(--color-text);
}

.claim-btn.small {
  padding: 8px 18px;
  font-size: 0.95rem;
}

.ghost-btn {
  padding: 8px 18px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: transparent;
  color: var(--color-text);
  font-size: 0.95rem;
  cursor: pointer;
}

.ghost-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.link-btn {
  margin-left: 6px;
  padding: 0;
  border: none;
  background: none;
  color: var(--color-link);
  font-size: 0.9rem;
  cursor: pointer;
  text-decoration: underline;
}

.claim-footnote {
  margin: 0;
  font-size: 0.85rem;
  color: var(--color-text-light);
}

.claim-back {
  display: inline-block;
  margin-top: 16px;
  font-size: 0.9rem;
}
</style>
