export const unavailableMaintenanceCapability = (source, reason) => ({
  source, canEnable: false, canInsert: false, canUpdate: false, canDelete: false,
  reason, insertReason: reason, updateReason: reason, deleteReason: reason,
  primaryKeys: [], resultPrimaryKeys: [], locatorKeys: [], resultLocatorKeys: [], identityColumns: [], insertColumns: [], updateColumns: [], columns: [],
})
