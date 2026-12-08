const valueInput = document.querySelector('#value')
const noteInput = document.querySelector('#note')
const msg = document.querySelector('#msg')
const list = document.querySelector('#list')

async function loadList() {
  const res = await fetch('/api/readings')
  const items = await res.json()
  list.innerHTML = items.map(item => `<li>${item.value}% ${item.note}</li>`).join('')
}

async function save() {
  const res = await fetch('/api/readings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ value: Number(valueInput.value), note: noteInput.value })
  })
  msg.textContent = res.ok ? 'Saved' : 'Error: ' + (await res.json()).error
}

document.querySelector('#save').addEventListener('click', save)
loadList()
