const main = require('../../../utils/catalog-photo-bytes')
const local = require('./catalog-photo-bytes')
const entry = src => typeof src === 'string' && src.startsWith('/') ? main[src] || local[src] : null

// A real file in private app storage also works when the runtime cannot resolve
// an image's dynamic package URL. Only the display path changes, never product data.
function isBundledCatalogPhoto(src) {
  return Boolean(entry(src) && typeof wx !== 'undefined' && wx.env?.USER_DATA_PATH
    && typeof wx.getFileSystemManager === 'function')
}

function materializeCatalogPhoto(src) {
  return new Promise((resolve, reject) => {
    if (!isBundledCatalogPhoto(src)) return reject(new Error('No packaged photo fallback'))
    const [hash, data] = entry(src)
    const filePath = wx.env.USER_DATA_PATH + '/af-catalog-' + hash + '.png'
    const fs = wx.getFileSystemManager()
    fs.access({ path: filePath, success: () => resolve(filePath), fail: () => {
      try { fs.writeFile({ filePath, data, encoding: 'base64', success: () => resolve(filePath), fail: reject }) }
      catch (error) { reject(error) }
    } })
  })
}

module.exports = { isBundledCatalogPhoto, materializeCatalogPhoto }
