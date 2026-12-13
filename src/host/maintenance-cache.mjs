import { MaintenanceError } from './data-sources/maintenance-error.mjs'

// One instance per connection. A catalog refresh drops checks but retains IDs for client rebind.
export class MaintenanceCache {
  #checks = new Map()
  #capabilities = new Map()

  invalidate() {
    this.#checks.clear()
  }

  clear() {
    this.invalidate()
    this.#capabilities.clear()
  }

  resolve(id) {
    if (!id) return true
    const capability = this.#capabilities.get(id)
    if (!capability?.canEnable) throw new MaintenanceError('维护能力已失效，请重新检查。')
    return capability
  }

  check(revision, input, probe) {
    const key = JSON.stringify([revision, input.source, input.schema, input.table, input.sql, input.resultColumns, input.structureRevision])
    const existing = this.#checks.get(key)
    if (existing && Date.now() - existing.time < 60000
      && (!existing.capabilityId || this.#capabilities.has(existing.capabilityId))) return existing.value

    const entry = { time: Date.now(), capabilityId: undefined }
    entry.value = probe().then(capability => {
      if (this.#checks.get(key) !== entry) throw new MaintenanceError('维护能力已失效，请重新检查。')
      if (capability.canEnable) {
        entry.capabilityId = capability.id
        this.#capabilities.set(capability.id, capability)
        if (this.#capabilities.size > 16) this.#capabilities.delete(this.#capabilities.keys().next().value)
      }
      return capability
    }).catch(error => {
      if (this.#checks.get(key) === entry) this.#checks.delete(key)
      throw error
    })
    this.#checks.delete(key)
    this.#checks.set(key, entry)
    if (this.#checks.size > 32) this.#checks.delete(this.#checks.keys().next().value)
    return entry.value
  }
}
