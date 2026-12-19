<template>
  <!-- The pedal catalog the Greywire apps show on Home (migration 101) -->
  <div class="panel">
    <h2>Pedal Catalog</h2>
    <p class="panel-note">
      What the Greywire apps show on Home, in this order: main pedals get a card
      each, upcoming ones a smaller "Next in the series" row. The apps pick each
      pedal's illustration by its slug and show a placeholder for a slug they
      don't know yet, so don't change the slug of a pedal the apps already show.
    </p>

    <div v-if="loading" class="status-msg">Loading...</div>
    <div v-else-if="pedals.length === 0" class="status-msg">The catalog is empty.</div>
    <div v-else class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>Order</th>
            <th>Pedal</th>
            <th>Tier</th>
            <th>Status</th>
            <th>Shown</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <template v-for="(p, i) in pedals" :key="p.id">
            <tr :class="{ hidden: !p.visible }">
              <td class="actions">
                <button class="btn-sm btn-secondary" :disabled="i === 0 || busy" @click="move(i, -1)" title="Move up">↑</button>
                <button class="btn-sm btn-secondary" :disabled="i === pedals.length - 1 || busy" @click="move(i, 1)" title="Move down">↓</button>
              </td>
              <td>
                {{ p.name }} <span class="sub">{{ p.type }}</span>
                <div class="sub mono">{{ p.slug }}</div>
              </td>
              <td>{{ p.tier === 'main' ? 'Main' : 'Upcoming' }}</td>
              <td>{{ p.status || '—' }}</td>
              <td>
                <input type="checkbox" :checked="p.visible" :disabled="busy" @change="setVisible(p, $event.target.checked)" />
              </td>
              <td class="actions">
                <button class="btn-sm" @click="startEdit(p)">Edit</button>
                <button class="btn-sm btn-danger" @click="remove(p)">Delete</button>
              </td>
            </tr>
            <tr v-if="editingId === p.id">
              <td colspan="6">
                <CatalogForm :draft="draft" />
                <div class="form-buttons">
                  <button @click="save" :disabled="busy || !canSave">Save</button>
                  <button class="btn-secondary" @click="editingId = null">Cancel</button>
                </div>
                <p v-if="formError" class="error">{{ formError }}</p>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
    <p v-if="listError" class="error">{{ listError }}</p>

    <div v-if="editingId === 'new'" class="new-form">
      <h3>Add a pedal</h3>
      <CatalogForm :draft="draft" />
      <div class="form-buttons">
        <button @click="save" :disabled="busy || !canSave">Add</button>
        <button class="btn-secondary" @click="editingId = null">Cancel</button>
      </div>
      <p v-if="formError" class="error">{{ formError }}</p>
    </div>
    <button v-else class="add-button" @click="startAdd">Add a pedal</button>
  </div>
</template>

<script setup>
import { ref, reactive, computed, h } from 'vue'

const pedals = ref([])
const loading = ref(true)
const busy = ref(false)
const listError = ref('')

const editingId = ref(null) // a catalog id, 'new', or null
const draft = reactive({ slug: '', name: '', type: '', blurb: '', status: '', tier: 'upcoming', visible: true })
const formError = ref('')

const canSave = computed(() => draft.slug.trim() && draft.name.trim() && draft.type.trim())

// The fields of one entry, shared by Add and Edit
const CatalogForm = (props) => {
  const d = props.draft
  const field = (label, key, attrs = {}, wide = false) => h('label', { class: wide ? 'wide' : '' }, [
    label,
    h(attrs.rows ? 'textarea' : 'input', {
      value: d[key],
      onInput: e => { d[key] = e.target.value },
      ...attrs
    })
  ])
  return h('div', { class: 'add-grid' }, [
    field('Name', 'name', { maxlength: 50, placeholder: 'Tap Changer' }),
    field('Slug', 'slug', { maxlength: 40, placeholder: 'tap-changer', class: 'mono' }),
    field('Type', 'type', { maxlength: 80, placeholder: 'Clean boost' }),
    field('Status', 'status', { maxlength: 30, placeholder: 'Prototyping' }),
    h('label', null, [
      'Tier',
      h('select', { value: d.tier, onChange: e => { d.tier = e.target.value } }, [
        h('option', { value: 'main' }, 'Main (a card each)'),
        h('option', { value: 'upcoming' }, 'Upcoming (next in the series)')
      ])
    ]),
    h('label', { class: 'check' }, [
      h('input', { type: 'checkbox', checked: d.visible, onChange: e => { d.visible = e.target.checked } }),
      'Shown in the apps'
    ]),
    field('Description', 'blurb', { maxlength: 500, rows: 3 }, true)
  ])
}
CatalogForm.props = ['draft']

async function load() {
  loading.value = true
  try {
    const res = await fetch('/api/admin/greywire/catalog', { credentials: 'include' })
    const data = await res.json()
    pedals.value = data.pedals || []
  } finally {
    loading.value = false
  }
}

function fill(p) {
  Object.assign(draft, {
    slug: p?.slug ?? '', name: p?.name ?? '', type: p?.type ?? '', blurb: p?.blurb ?? '',
    status: p?.status ?? '', tier: p?.tier ?? 'upcoming', visible: p?.visible ?? true
  })
  formError.value = ''
}

function startAdd() {
  fill(null)
  editingId.value = 'new'
}

function startEdit(p) {
  fill(p)
  editingId.value = p.id
}

async function send(url, method, body) {
  busy.value = true
  try {
    const res = await fetch(url, {
      method,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    const data = await res.json().catch(() => ({}))
    return res.ok ? '' : (data.message || 'Something went wrong')
  } finally {
    busy.value = false
  }
}

async function save() {
  const isNew = editingId.value === 'new'
  const body = { ...draft }
  for (const key of ['slug', 'name', 'type', 'blurb', 'status']) body[key] = body[key].trim()
  const err = await send(
    isNew ? '/api/admin/greywire/catalog' : `/api/admin/greywire/catalog/${editingId.value}`,
    isNew ? 'POST' : 'PATCH',
    body
  )
  if (err) {
    formError.value = err
    return
  }
  editingId.value = null
  await load()
}

async function setVisible(p, visible) {
  listError.value = await send(`/api/admin/greywire/catalog/${p.id}`, 'PATCH', { visible })
  await load()
}

async function move(i, by) {
  const ids = pedals.value.map(p => p.id)
  ;[ids[i], ids[i + by]] = [ids[i + by], ids[i]]
  listError.value = await send('/api/admin/greywire/catalog/order', 'PUT', { ids })
  await load()
}

async function remove(p) {
  if (!confirm(`Delete ${p.name} from the catalog? To take it off the apps for now, untick Shown instead.`)) return
  listError.value = await send(`/api/admin/greywire/catalog/${p.id}`, 'DELETE')
  if (editingId.value === p.id) editingId.value = null
  await load()
}

load()
</script>

<style scoped>
h2 { color: var(--color-text); font-size: 1rem; margin: 0 0 12px; }
h3 { color: var(--color-text); font-size: 0.95rem; margin: 16px 0 8px; }

.panel {
  background: var(--color-background-card);
  border-radius: 8px;
  padding: 20px;
  margin-bottom: 20px;
}
.panel-note { font-size: 0.85rem; color: var(--color-text-light); margin: 0 0 12px; }

:deep(.add-grid) {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
  margin-bottom: 12px;
}
:deep(.add-grid label) {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 0.85rem;
  color: var(--color-text-muted);
}
:deep(.add-grid label.check) { flex-direction: row; align-items: center; gap: 8px; }
:deep(.add-grid .wide) { grid-column: 1 / -1; }
:deep(input:not([type=checkbox])), :deep(textarea), :deep(select) {
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-background-input);
  color: var(--color-text);
  font-size: 0.9rem;
}
:deep(textarea) { resize: vertical; font-family: inherit; }
:deep(.mono), .mono { font-family: monospace; }

.table-wrap { overflow-x: auto; }
.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9rem;
  margin-top: 12px;
}
.data-table th, .data-table td {
  border: 1px solid var(--color-border);
  padding: 8px 10px;
  text-align: left;
  color: var(--color-text);
  vertical-align: top;
}
.data-table thead { background: var(--color-background-soft); }
.data-table tr.hidden td { opacity: 0.55; }
.sub { font-size: 0.8rem; color: var(--color-text-light); }
.actions { white-space: nowrap; }
.actions button + button { margin-left: 4px; }
.form-buttons { display: flex; gap: 8px; }
.add-button { margin-top: 12px; }
.new-form { margin-top: 8px; }

.status-msg { color: var(--color-text-muted, #888); font-style: italic; padding: 12px 0; }
.error { color: var(--color-error); font-size: 0.85rem; margin: 6px 0 0; }

button {
  padding: 8px 14px;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  background: var(--color-accent);
  color: white;
  font-size: 0.9rem;
}
button:hover { background: var(--color-accent-hover); }
button:disabled { opacity: 0.5; cursor: not-allowed; }
.btn-secondary { background: var(--color-background-soft); color: var(--color-text); border: 1px solid var(--color-border); }
.btn-secondary:hover { background: var(--color-border); }
.btn-danger { background: var(--color-error, #dc3545); }
.btn-danger:hover { background: #c82333; }
.btn-sm { padding: 4px 10px; font-size: 0.8rem; }
</style>
