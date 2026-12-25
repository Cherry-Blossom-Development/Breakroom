<script setup>
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue'
import { chat } from '@/stores/chat.js'
import { user } from '@/stores/user.js'
import { moderationStore } from '@/stores/moderation.js'
import FlagDialog from '@/components/FlagDialog.vue'
import ImageLightbox from '@/components/ImageLightbox.vue'
import OnlineStatusDot from '@/components/OnlineStatusDot.vue'
import { renderMessage } from '@/utilities/linkify.js'

const messageInput = ref('')
const messagesContainer = ref(null)
const typingTimeout = ref(null)
const imageInput = ref(null)
const uploadingImage = ref(false)
const videoInput = ref(null)
const uploadingVideo = ref(false)
const showAttachMenu = ref(false)
const isPrepending = ref(false)
const messageInputEl = ref(null)

// @mention autocomplete state
const mentionQuery = ref('')
const mentionResults = ref([])
const mentionActive = ref(false)
const mentionIndex = ref(0)
let mentionDebounce = null

// Grows a textarea to fit its content, capped at maxEm (em units, relative to
// the textarea's own font-size) so the cap scales with the user's text size
// instead of clipping content at a fixed pixel height when text is larger.
function autoGrowTextarea(el, maxEm) {
  if (!el) return
  const maxHeight = maxEm * parseFloat(getComputedStyle(el).fontSize)
  el.style.height = 'auto'
  el.style.height = Math.min(el.scrollHeight, maxHeight) + 'px'
}

const toggleAttachMenu = () => {
  showAttachMenu.value = !showAttachMenu.value
}

const closeAttachMenu = () => {
  showAttachMenu.value = false
}

// Get current room info (checks both rooms and DMs)
const currentRoom = computed(() => {
  return chat.rooms.find(r => r.id === chat.currentRoom)
    || chat.dms.find(r => r.id === chat.currentRoom)
})

const isDM = computed(() => currentRoom.value?.type === 'dm')

const currentRoomName = computed(() => {
  if (!currentRoom.value) return 'Chat'
  if (currentRoom.value.type === 'dm') return currentRoom.value.partner_handle
  return currentRoom.value.name
})

const currentRoomDescription = computed(() => {
  if (!currentRoom.value || currentRoom.value.type === 'dm') return null
  return currentRoom.value.description
})

// Auto-scroll to bottom when new messages arrive
const scrollToBottom = () => {
  const doScroll = () => {
    if (messagesContainer.value) {
      messagesContainer.value.scrollTop = messagesContainer.value.scrollHeight
    }
  }

  // Use nextTick + delay to ensure DOM is fully updated
  nextTick(() => {
    setTimeout(doScroll, 100)
  })
}

// Screen-reader-only live region text. Assigning it re-announces even if the
// text is identical to last time, since aria-live watches for DOM mutation.
const liveAnnouncement = ref('')

function describeMessage(msg) {
  if (msg.message) {
    return msg.message.length > 50 ? msg.message.slice(0, 50) + '…' : msg.message
  }
  if (msg.image_path) return 'sent an image'
  if (msg.video_path) return 'sent a video'
  return 'sent a message'
}

// Tracks which room we last checked, so a room switch (which also changes
// chat.messages.length) isn't mistaken for a new incoming message.
let lastAnnouncedRoom = chat.currentRoom

// Watch for new messages — skip scroll when we're prepending older messages
watch(() => chat.messages.length, (newLen, oldLen) => {
  if (!isPrepending.value) {
    scrollToBottom()
  }

  const roomChanged = chat.currentRoom !== lastAnnouncedRoom
  lastAnnouncedRoom = chat.currentRoom

  if (!isPrepending.value && !roomChanged && newLen > oldLen) {
    const last = chat.messages[chat.messages.length - 1]
    if (last && last.handle !== user.username) {
      liveAnnouncement.value = `New message from ${last.handle}: ${describeMessage(last)}`
    }
  }
}, { flush: 'post' })

// Watch for messages array replacement (happens when joining/switching rooms)
watch(() => chat.messages, () => {
  if (!isPrepending.value) {
    scrollToBottom()
  }
}, { flush: 'post' })

// Load older messages — called by scroll handler and "load more" button
const loadOlderMessages = async () => {
  if (!messagesContainer.value || !chat.hasOlderMessages || chat.isLoadingOlderMessages) return

  const container = messagesContainer.value
  const prevScrollHeight = container.scrollHeight

  isPrepending.value = true
  await chat.fetchOlderMessages()
  await nextTick()

  // Restore scroll position so the view doesn't jump
  container.scrollTop = container.scrollHeight - prevScrollHeight
  isPrepending.value = false
}

// Load older messages when user scrolls near the top
const handleScroll = async () => {
  if (!messagesContainer.value || !chat.hasOlderMessages || chat.isLoadingOlderMessages) return
  if (messagesContainer.value.scrollTop > 100) return
  loadOlderMessages()
}

// Handle sending a message
const sendMessage = () => {
  if (mentionActive.value) return  // let Enter select the mention
  if (messageInput.value.trim()) {
    chat.sendMessage(messageInput.value)
    messageInput.value = ''
    nextTick(() => { if (messageInputEl.value) messageInputEl.value.style.height = 'auto' })
    chat.stopTyping()
  }
}

// Detect @mention trigger and navigate the dropdown
const handleMentionKeydown = (e) => {
  if (!mentionActive.value) return
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    mentionIndex.value = (mentionIndex.value + 1) % mentionResults.value.length
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    mentionIndex.value = (mentionIndex.value - 1 + mentionResults.value.length) % mentionResults.value.length
  } else if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault()
    selectMention(mentionResults.value[mentionIndex.value])
  } else if (e.key === 'Escape') {
    closeMention()
  }
}

const closeMention = () => {
  mentionActive.value = false
  mentionResults.value = []
  mentionQuery.value = ''
  mentionIndex.value = 0
}

const selectMention = (user) => {
  if (!user) return
  // Replace the trailing @query with @handle + space
  const val = messageInput.value
  const atPos = val.lastIndexOf('@')
  messageInput.value = val.substring(0, atPos) + '@' + user.handle + ' '
  closeMention()
  nextTick(() => messageInputEl.value?.focus())
}

// Handle typing indicator and mention detection
const handleTyping = () => {
  autoGrowTextarea(messageInputEl.value, 7.5)
  chat.startTyping()

  if (typingTimeout.value) clearTimeout(typingTimeout.value)
  typingTimeout.value = setTimeout(() => { chat.stopTyping() }, 2000)

  // Check for @mention pattern
  const val = messageInput.value
  const atPos = val.lastIndexOf('@')
  if (atPos !== -1) {
    const after = val.substring(atPos + 1)
    // Only trigger if after @ is word chars (no spaces) and cursor is right after
    if (/^\w{0,30}$/.test(after)) {
      mentionQuery.value = after
      mentionIndex.value = 0
      clearTimeout(mentionDebounce)
      if (after.length === 0) {
        // Show recent friends immediately on bare @
        mentionDebounce = setTimeout(async () => {
          mentionResults.value = await chat.searchMentions('')
          mentionActive.value = mentionResults.value.length > 0
        }, 0)
      } else {
        mentionDebounce = setTimeout(async () => {
          mentionResults.value = await chat.searchMentions(after)
          mentionActive.value = mentionResults.value.length > 0
        }, 150)
      }
      return
    }
  }
  closeMention()
}

// Format timestamp - show date if not today
const formatTime = (timestamp) => {
  const date = new Date(timestamp)
  const today = new Date()
  const isToday = date.getFullYear() === today.getFullYear() &&
                  date.getMonth() === today.getMonth() &&
                  date.getDate() === today.getDate()

  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

  if (isToday) {
    return time
  }

  const dateStr = date.toLocaleDateString([], { month: 'short', day: 'numeric' })
  return `${dateStr}, ${time}`
}

// Check if message is from current user
const isOwnMessage = (handle) => {
  return handle === user.username
}

const flaggingMessageId = ref(null)
const editingMessageId = ref(null)
const editText = ref('')
const editInputEl = ref(null)
const deletingMessageId = ref(null)
const openMenuId = ref(null)

const toggleMsgMenu = (id) => {
  openMenuId.value = openMenuId.value === id ? null : id
}

const handleMsgMenuOutsideClick = (e) => {
  if (!e.target.closest('.msg-menu-wrapper')) {
    openMenuId.value = null
  }
}

const startEdit = (msg) => {
  editingMessageId.value = msg.id
  editText.value = msg.message
  deletingMessageId.value = null
  nextTick(() => {
    autoGrowTextarea(editInputEl.value, 12.5)
    editInputEl.value?.focus()
  })
}

const cancelEdit = () => {
  editingMessageId.value = null
  editText.value = ''
}

const handleEditInput = () => {
  autoGrowTextarea(editInputEl.value, 12.5)
}

const saveEdit = async (messageId) => {
  const text = editText.value.trim()
  if (!text) return
  try {
    await chat.editMessage(messageId, text)
    cancelEdit()
  } catch {
    // error shown via chat.error
  }
}

const confirmDelete = async (messageId) => {
  deletingMessageId.value = null
  try {
    await chat.deleteMessage(messageId)
  } catch {
    // error shown via chat.error
  }
}

const blockUser = async (msg) => {
  if (!msg.user_id) return
  if (moderationStore.isBlocked(msg.user_id)) {
    const res = await fetch(`/api/moderation/block/${msg.user_id}`, { method: 'DELETE', credentials: 'include' })
    if (!res.ok) return
    moderationStore.removeBlock(msg.user_id)
  } else {
    const res = await fetch(`/api/moderation/block/${msg.user_id}`, { method: 'POST', credentials: 'include' })
    if (!res.ok) return
    moderationStore.addBlock(msg.user_id)
  }
  // The backend leaves a blocked person's messages out of shared rooms
  await chat.reloadMessages()
}

// Get image URL
const getImageUrl = (imagePath) => {
  if (!imagePath) return null
  return `/api/uploads/${imagePath}`
}

// Lightbox for viewing shared images full-size, in place
const lightboxSrc = ref(null)
const openLightbox = (src) => {
  lightboxSrc.value = src
}

// Get video URL
const getVideoUrl = (videoPath) => {
  if (!videoPath) return null
  return `/api/uploads/${videoPath}`
}

// Trigger image file input
const triggerImageUpload = () => {
  imageInput.value?.click()
}

// Handle image selection and upload
const onImageSelected = async (event) => {
  const file = event.target.files[0]
  if (!file) return

  if (!chat.currentRoom) {
    chat.error = 'Please join a room first'
    return
  }

  uploadingImage.value = true
  liveAnnouncement.value = 'Uploading image'

  const formData = new FormData()
  formData.append('image', file)

  try {
    const res = await fetch(`/api/chat/rooms/${chat.currentRoom}/image`, {
      method: 'POST',
      credentials: 'include',
      body: formData
    })

    if (!res.ok) {
      const data = await res.json()
      throw new Error(data.message || 'Failed to upload image')
    }

    // Message will be received via socket
    liveAnnouncement.value = 'Image sent'
  } catch (err) {
    console.error('Error uploading image:', err)
    chat.error = err.message
    liveAnnouncement.value = 'Upload failed'
  } finally {
    uploadingImage.value = false
    event.target.value = ''
  }
}

// Trigger video file input
const triggerVideoUpload = () => {
  videoInput.value?.click()
}

// Handle video selection and upload
const onVideoSelected = async (event) => {
  const file = event.target.files[0]
  if (!file) return

  if (!chat.currentRoom) {
    chat.error = 'Please join a room first'
    return
  }

  uploadingVideo.value = true
  liveAnnouncement.value = 'Uploading video'

  const formData = new FormData()
  formData.append('video', file)

  try {
    const res = await fetch(`/api/chat/rooms/${chat.currentRoom}/video`, {
      method: 'POST',
      credentials: 'include',
      body: formData
    })

    if (!res.ok) {
      const data = await res.json()
      throw new Error(data.message || 'Failed to upload video')
    }

    // Message will be received via socket
    liveAnnouncement.value = 'Video sent'
  } catch (err) {
    console.error('Error uploading video:', err)
    chat.error = err.message
    liveAnnouncement.value = 'Upload failed'
  } finally {
    uploadingVideo.value = false
    event.target.value = ''
  }
}

// Attach/detach scroll listener reactively — handles the case where
// messagesContainer is null at mount because chat.currentRoom isn't set yet
watch(messagesContainer, (newEl, oldEl) => {
  if (oldEl) oldEl.removeEventListener('scroll', handleScroll)
  if (newEl) newEl.addEventListener('scroll', handleScroll)
})

onMounted(() => {
  // Chat initialization (connect, fetch rooms, join) is handled by AppSidebar
  scrollToBottom()
  document.addEventListener('click', handleMsgMenuOutsideClick)
})

onUnmounted(() => {
  document.removeEventListener('click', handleMsgMenuOutsideClick)
  chat.leaveRoom()
  chat.disconnect()
})
</script>

<template>
  <main class="chat-page">
    <div class="chat-container">
      <div v-if="!chat.currentRoom" class="no-room-selected">
        <p>Select a room from the sidebar to start chatting</p>
      </div>
      <template v-else>
        <div class="chat-header">
          <div class="room-info">
            <div class="room-title">
              <span
                class="connection-dot"
                :class="chat.connected ? 'dot-connected' : 'dot-disconnected'"
                role="img"
                :aria-label="chat.connected ? 'Connected' : 'Disconnected'"
                :title="chat.connected ? 'Connected' : 'Disconnected'"
              >
                <svg v-if="chat.connected" aria-hidden="true" viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 8 6.5 12 13 4"/></svg>
                <svg v-else aria-hidden="true" viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="3" y1="3" x2="13" y2="13"/><line x1="13" y1="3" x2="3" y2="13"/></svg>
              </span>
              <h2>{{ isDM ? '@' : '#' }} {{ currentRoomName }}</h2>
            </div>
            <p v-if="currentRoomDescription" class="room-description">{{ currentRoomDescription }}</p>
          </div>
        </div>

        <div class="messages-container" ref="messagesContainer">
          <div v-if="chat.isLoadingOlderMessages" class="loading-older">
            <span class="loading-spinner"></span>
            Loading older messages...
          </div>

          <div v-else-if="chat.hasOlderMessages" class="load-more-btn-wrapper">
            <button class="load-more-btn" @click="loadOlderMessages">
              ↑ Load older messages
            </button>
          </div>

          <div v-if="chat.messages.length === 0" class="no-messages">
            No messages yet. Start the conversation!
          </div>

          <div
            v-for="msg in chat.messages"
            :key="msg.id"
            class="message"
            :class="{ own: isOwnMessage(msg.handle), 'message-scheduled': msg.is_scheduled }"
          >
            <div class="message-header">
              <OnlineStatusDot :user-id="msg.user_id" />
              <RouterLink :to="`/user/${msg.handle}`" class="message-author">{{ msg.handle }}</RouterLink>
              <div class="msg-header-right">
                <span class="message-time">{{ formatTime(msg.created_at) }}</span>
                <div class="msg-menu-wrapper" @click.stop>
                  <button
                    class="msg-menu-btn"
                    @click="toggleMsgMenu(msg.id)"
                    aria-label="Message options"
                    aria-haspopup="true"
                    :aria-expanded="openMenuId === msg.id"
                  >
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>
                  </button>
                  <div v-if="openMenuId === msg.id" class="msg-dropdown">
                    <template v-if="isOwnMessage(msg.handle)">
                      <button v-if="msg.message" class="msg-dropdown-item" @click="startEdit(msg); openMenuId = null">Edit</button>
                      <button class="msg-dropdown-item danger" @click="deletingMessageId = msg.id; openMenuId = null">Delete</button>
                    </template>
                    <template v-else>
                      <button class="msg-dropdown-item danger" @click="flaggingMessageId = msg.id; openMenuId = null">Report</button>
                      <button class="msg-dropdown-item danger" @click="blockUser(msg); openMenuId = null">{{ moderationStore.isBlocked(msg.user_id) ? 'Unblock User' : 'Block User' }}</button>
                    </template>
                  </div>
                </div>
              </div>
            </div>
            <div v-if="deletingMessageId === msg.id" class="delete-confirm-bar">
              Delete this message?
              <button @click="confirmDelete(msg.id)" class="delete-confirm-yes">Yes, delete</button>
              <button @click="deletingMessageId = null" class="delete-confirm-no">Cancel</button>
            </div>
            <div v-if="msg.image_path" class="message-image">
              <img
                :src="getImageUrl(msg.image_path)"
                :alt="isOwnMessage(msg.handle) ? 'Image you sent, tap to view full size' : `Image from ${msg.handle}, tap to view full size`"
                @click="openLightbox(getImageUrl(msg.image_path))"
              />
            </div>
            <div v-if="msg.video_path" class="message-video">
              <video controls :src="getVideoUrl(msg.video_path)">
                Your browser does not support video playback.
              </video>
            </div>
            <div v-if="msg.message" class="message-content">
              <template v-if="editingMessageId === msg.id">
                <textarea
                  :ref="el => editInputEl = el"
                  v-model="editText"
                  @input="handleEditInput"
                  @keydown.enter.exact.prevent="saveEdit(msg.id)"
                  @keydown.escape="cancelEdit"
                  class="edit-input"
                  maxlength="1000"
                  rows="1"
                />
                <div class="edit-actions">
                  <button @click="saveEdit(msg.id)" class="edit-save-btn">Save</button>
                  <button @click="cancelEdit" class="edit-cancel-btn">Cancel</button>
                </div>
              </template>
              <template v-else><span v-html="renderMessage(msg.message)"></span></template>
            </div>
            <FlagDialog
              :visible="flaggingMessageId === msg.id"
              content-type="chat_message"
              :content-id="msg.id"
              @close="flaggingMessageId = null"
              @flagged="flaggingMessageId = null"
            />
          </div>
        </div>

        <div v-if="chat.typingUsers.length > 0" class="typing-indicator">
          {{ chat.typingUsers.join(', ') }} {{ chat.typingUsers.length === 1 ? 'is' : 'are' }} typing...
        </div>

        <div class="message-input-wrapper">
          <!-- Attachment menu popup -->
          <div v-if="showAttachMenu" class="attach-menu">
            <button
              type="button"
              class="attach-option"
              @click="triggerImageUpload(); closeAttachMenu()"
              :disabled="!chat.connected || uploadingImage"
            >
              <span class="attach-icon" aria-hidden="true">🖼️</span>
              <span>Image</span>
            </button>
            <button
              type="button"
              class="attach-option"
              @click="triggerVideoUpload(); closeAttachMenu()"
              :disabled="!chat.connected || uploadingVideo"
            >
              <span class="attach-icon" aria-hidden="true">🎬</span>
              <span>Video</span>
            </button>
          </div>

          <div class="message-input-container">
            <input
              ref="imageInput"
              type="file"
              accept="image/*"
              class="hidden-input"
              @change="onImageSelected"
            />
            <input
              ref="videoInput"
              type="file"
              accept="video/*"
              class="hidden-input"
              @change="onVideoSelected"
            />
            <button
              type="button"
              class="attach-btn"
              @click="toggleAttachMenu"
              :disabled="!chat.connected"
              :class="{ active: showAttachMenu }"
              :aria-label="uploadingImage || uploadingVideo ? 'Uploading attachment' : 'Add attachment'"
              aria-haspopup="true"
              :aria-expanded="showAttachMenu"
            >
              <span v-if="uploadingImage || uploadingVideo" class="uploading" aria-hidden="true">...</span>
              <span v-else class="plus-icon" aria-hidden="true">+</span>
            </button>
            <div class="mention-dropdown" v-if="mentionActive && mentionResults.length > 0">
              <div
                v-for="(u, i) in mentionResults"
                :key="u.id"
                class="mention-option"
                :class="{ active: i === mentionIndex }"
                @mousedown.prevent="selectMention(u)"
              >
                <span class="mention-option-handle">@{{ u.handle }}</span>
                <span v-if="u.first_name || u.last_name" class="mention-option-name">{{ u.first_name }} {{ u.last_name }}</span>
              </div>
            </div>
            <textarea
              ref="messageInputEl"
              v-model="messageInput"
              @keydown="handleMentionKeydown"
              @keydown.enter.exact.prevent="sendMessage"
              @input="handleTyping"
              @focus="closeAttachMenu"
              @blur="closeMention"
              placeholder="Type a message..."
              maxlength="1000"
              rows="1"
              :disabled="!chat.connected"
            />
            <button class="send-btn" @click="sendMessage" :disabled="!chat.connected || !messageInput.trim()">
              Send
            </button>
          </div>
        </div>

        <div v-if="chat.error" class="error-message">
          {{ chat.error }}
          <button @click="chat.clearError" class="dismiss-btn">Dismiss</button>
        </div>
      </template>
    </div>

    <ImageLightbox :visible="!!lightboxSrc" :src="lightboxSrc" alt="Shared image" @close="lightboxSrc = null" />

    <div class="sr-only" aria-live="polite" role="status">{{ liveAnnouncement }}</div>
  </main>
</template>

<style scoped>
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.chat-page {
  /* --gw-site-nav-height: the Greywire site nav above the page (greywire.css) */
  height: calc(100vh - 20px - var(--gw-site-nav-height, 0px));
  padding: 10px;
}

.chat-container {
  height: 100%;
  background: var(--color-background-card);
  display: flex;
  flex-direction: column;
  border-radius: var(--card-radius);
  overflow: hidden;
  box-shadow: var(--card-shadow);
}

.chat-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 15px 20px;
  border-bottom: 1px solid var(--color-border);
}

.chat-header h2 {
  margin: 0;
  color: var(--color-text);
}

.room-title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.connection-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  flex-shrink: 0;
}

.dot-connected {
  background-color: rgba(52, 199, 89, 0.18);
  color: #248a3d;
}

.dot-disconnected {
  background-color: rgba(255, 59, 48, 0.18);
  color: #ff3b30;
}

.room-description {
  margin: 4px 0 0 0;
  font-size: 0.85em;
  color: var(--color-text-muted);
}

.messages-container {
  flex: 1;
  overflow-y: auto;
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.no-room-selected {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-light);
  font-style: italic;
  font-size: 1.1em;
}

.no-messages {
  text-align: center;
  color: var(--color-text-light);
  margin-top: 40px;
}

.message {
  max-width: 70%;
  padding: 10px 15px;
  border-radius: 15px;
  background: var(--color-background-soft);
  align-self: flex-start;
  color: var(--color-text);
}

.message.message-scheduled {
  background: rgba(237, 137, 54, 0.09);
  border-left: 2px solid rgba(237, 137, 54, 0.55);
}

.message.own {
  background: var(--color-accent);
  color: white;
  align-self: flex-end;
}

.message-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-bottom: 5px;
  font-size: 0.75em;
  opacity: 0.8;
}

.message-author {
  font-weight: bold;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: inherit;
  text-decoration: none;
}

.message-author:hover {
  text-decoration: underline;
}

.msg-header-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.message-time {
  white-space: nowrap;
}

.msg-menu-wrapper {
  position: relative;
}

.msg-menu-btn {
  background: none;
  border: none;
  padding: 2px 3px;
  cursor: pointer;
  color: inherit;
  opacity: 0;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  border-radius: 3px;
  transition: opacity 0.15s;
}

.message:hover .msg-menu-btn {
  opacity: 0.5;
}

.msg-menu-btn:hover {
  opacity: 1 !important;
  background: rgba(0, 0, 0, 0.08);
}

.message.own .msg-menu-btn:hover {
  background: rgba(255, 255, 255, 0.2);
}

.msg-dropdown {
  position: absolute;
  right: 0;
  top: calc(100% + 2px);
  background: var(--color-background-card);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  box-shadow: var(--shadow-lg);
  min-width: 120px;
  z-index: 100;
  overflow: hidden;
}

.msg-dropdown-item {
  display: block;
  width: 100%;
  padding: 8px 14px;
  background: none;
  border: none;
  text-align: left;
  font-size: 0.85em;
  color: var(--color-text);
  cursor: pointer;
  white-space: nowrap;
}

.msg-dropdown-item:hover {
  background: var(--color-background-hover);
}

.msg-dropdown-item.danger {
  color: var(--color-error, #ff3b30);
}

.msg-dropdown-item.danger:hover {
  background: var(--color-error-bg, rgba(255, 59, 48, 0.08));
}

.delete-confirm-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.8em;
  color: var(--color-error, #ff3b30);
  margin-bottom: 6px;
  flex-wrap: wrap;
}

.delete-confirm-yes {
  padding: 2px 10px;
  background: var(--color-error, #ff3b30);
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.9em;
}

.delete-confirm-yes:hover {
  opacity: 0.85;
}

.delete-confirm-no {
  padding: 2px 10px;
  background: none;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.9em;
  color: var(--color-text);
}

.delete-confirm-no:hover {
  background: var(--color-background-hover);
}

.edit-input {
  width: 100%;
  padding: 4px 8px;
  border: 1px solid var(--color-accent);
  border-radius: 6px;
  font-size: inherit;
  font-family: inherit;
  line-height: 1.4;
  background: var(--color-background-input);
  color: var(--color-text);
  outline: none;
  box-sizing: border-box;
  resize: none;
  overflow-y: auto;
  max-height: 12.5em;
  white-space: pre-wrap;
  word-wrap: break-word;
}

.message.own .edit-input {
  background: rgba(255, 255, 255, 0.2);
  border-color: rgba(255, 255, 255, 0.6);
  color: white;
}

.message.own .edit-input::placeholder {
  color: rgba(255, 255, 255, 0.6);
}

.edit-actions {
  display: flex;
  gap: 6px;
  margin-top: 4px;
}

.edit-save-btn {
  padding: 2px 10px;
  background: var(--color-accent);
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.85em;
}

.message.own .edit-save-btn {
  background: rgba(255, 255, 255, 0.3);
  border: 1px solid rgba(255, 255, 255, 0.6);
}

.edit-cancel-btn {
  padding: 2px 10px;
  background: none;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.85em;
  color: var(--color-text);
}

.message.own .edit-cancel-btn {
  border-color: rgba(255, 255, 255, 0.4);
  color: white;
}

.message-content {
  word-wrap: break-word;
  line-height: 1.4;
  white-space: pre-wrap;
}

.message-image {
  margin: 6px 0;
}

.message-image img {
  max-width: 100%;
  max-height: 300px;
  border-radius: 8px;
  cursor: pointer;
}

.message-video {
  margin: 6px 0;
}

.message-video video {
  max-width: 100%;
  max-height: 300px;
  border-radius: 8px;
}

.typing-indicator {
  padding: 5px 20px;
  font-size: 0.85em;
  color: var(--color-text-light);
  font-style: italic;
}

.message-input-wrapper {
  position: relative;
  border-top: 1px solid var(--color-border);
}

.message-input-container {
  display: flex;
  padding: 12px;
  gap: 8px;
  align-items: flex-end;
  position: relative;
}

.message-input-container textarea {
  flex: 1;
  min-width: 0;
  padding: 10px 15px;
  border: 1px solid var(--color-border);
  border-radius: 20px;
  font-size: 1em;
  outline: none;
  background: var(--color-background-input);
  color: var(--color-text);
  resize: none;
  overflow-y: auto;
  line-height: 1.4;
  max-height: 7.5em;
  font-family: inherit;
}

.message-input-container textarea:focus {
  border-color: var(--color-accent);
}

.message-input-container textarea:disabled {
  background: var(--color-background-soft);
}

.hidden-input {
  display: none;
}

.attach-btn {
  width: 42px;
  height: 42px;
  padding: 0;
  background: var(--color-button-secondary);
  color: var(--color-text);
  border: none;
  border-radius: 50%;
  cursor: pointer;
  font-size: 1.5em;
  font-weight: 300;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: transform 0.2s ease, background-color 0.2s ease;
}

.attach-btn:hover:not(:disabled) {
  background: var(--color-button-secondary-hover);
}

.attach-btn.active {
  background: var(--color-accent);
  color: white;
  transform: rotate(45deg);
}

.attach-btn:disabled {
  background: var(--color-button-disabled);
  cursor: not-allowed;
}

.attach-btn .plus-icon {
  line-height: 1;
}

.attach-btn .uploading {
  font-size: 0.8em;
}

.send-btn {
  padding: 10px 20px;
  background: var(--color-accent);
  color: white;
  border: none;
  border-radius: 25px;
  cursor: pointer;
  font-size: 0.95em;
  font-weight: 500;
  flex-shrink: 0;
}

.send-btn:hover:not(:disabled) {
  background: var(--color-accent-hover);
}

.send-btn:disabled {
  background: var(--color-button-disabled);
  cursor: not-allowed;
}

.attach-menu {
  position: absolute;
  bottom: 100%;
  left: 12px;
  background: var(--color-background-card);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  box-shadow: var(--shadow-lg);
  padding: 8px;
  display: flex;
  gap: 8px;
  margin-bottom: 8px;
  z-index: 10;
}

.attach-option {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 12px 20px;
  background: var(--color-background-soft);
  border: none;
  border-radius: 8px;
  cursor: pointer;
  color: var(--color-text);
  font-size: 0.85em;
  transition: background-color 0.15s ease;
}

.attach-option:hover:not(:disabled) {
  background: var(--color-background-hover);
}

.attach-option:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.attach-icon {
  font-size: 1.5em;
}

.mention-dropdown {
  position: absolute;
  bottom: 100%;
  left: 0;
  right: 0;
  background: var(--color-background-card);
  border: 1px solid var(--color-border);
  border-radius: 10px;
  box-shadow: var(--shadow-lg);
  overflow: hidden;
  z-index: 20;
  margin-bottom: 4px;
}

.mention-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  cursor: pointer;
  font-size: 0.88rem;
}

.mention-option:hover,
.mention-option.active {
  background: var(--color-background-hover);
}

.mention-option-handle {
  font-weight: 600;
  color: var(--color-accent);
}

.mention-option-name {
  color: var(--color-text-muted);
  font-size: 0.82rem;
}

:deep(.mention-highlight) {
  background: rgba(99, 91, 255, 0.12);
  color: #6355e8;
  border-radius: 3px;
  padding: 1px 4px;
  font-weight: 600;
}

.message.own :deep(.mention-highlight) {
  background: rgba(255, 255, 255, 0.25);
  color: white;
}

:deep(.chat-link) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 9px;
  background: var(--color-accent);
  color: white;
  border-radius: 12px;
  font-size: 0.9em;
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  vertical-align: middle;
}

:deep(.chat-link:hover) {
  opacity: 0.85;
}

:deep(.chat-link-icon) {
  flex-shrink: 0;
}

.message.own :deep(.chat-link) {
  background: rgba(255, 255, 255, 0.25);
}

.error-message {
  padding: 10px 20px;
  background: var(--color-error-bg);
  color: var(--color-error);
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 0.9em;
}

.dismiss-btn {
  background: none;
  border: none;
  color: var(--color-error);
  cursor: pointer;
  text-decoration: underline;
}

.loading-older {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 10px;
  font-size: 0.85em;
  color: var(--color-text-muted);
}

.load-more-btn-wrapper {
  display: flex;
  justify-content: center;
  padding: 8px 0;
}

.load-more-btn {
  background: none;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  padding: 4px 14px;
  font-size: 0.82em;
  color: var(--color-text-muted);
  cursor: pointer;
}

.load-more-btn:hover {
  background: var(--color-background-mute);
  color: var(--color-text);
}

.loading-spinner {
  display: inline-block;
  width: 14px;
  height: 14px;
  border: 2px solid var(--color-border);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

/* Tablet */
@media (max-width: 768px) {
  .chat-page {
    height: calc(100vh - 58px);
    padding: 5px;
  }

  .chat-header {
    padding: 10px 15px;
  }

  .chat-header h2 {
    font-size: 1.1rem;
  }

  .message-input-container {
    padding: 8px;
    gap: 6px;
  }

  .message-input-container textarea {
    padding: 8px 12px;
    font-size: 0.95em;
  }

  .attach-btn {
    width: 38px;
    height: 38px;
    font-size: 1.3em;
  }

  .send-btn {
    padding: 8px 14px;
    font-size: 0.9em;
  }

  .attach-menu {
    left: 8px;
  }

  .attach-option {
    padding: 10px 16px;
  }

  .message {
    max-width: 85%;
  }
}

</style>
