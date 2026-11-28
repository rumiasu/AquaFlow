// 图库分类只描述包装。一次性大瓶和箱装在商品表里都是 category 2。
const GROUPS = ['全部', '桶装', '瓶装', '押金待核', '其他']
const [ , barrel, bottled, , other] = GROUPS
const disposable = bottled, bottle = bottled, carton = bottled

// 同款更换包装图时共用 SKU。无法核对的水种、容量或箱规留空，按实物填写。
const rows = [
  ['binglu-189-store', barrel, '冰露', '包装饮用水', '18.9L'],
  ['ces-tbon-pure-189', barrel, '怡宝', '饮用纯净水', '18.9L'],
  ['ganten-mineral-189-merchant', barrel, '景田', '饮用天然矿泉水', '18.9L'],
  ['ganten-pure-barrel-merchant', barrel, '景田', '饮用纯净水', '18.9L'],
  ['laoshan-spring-barrel', barrel, '崂山', '山泉水', '18.9L'],
  ['laoshan-mineral-barrel', barrel, '崂山', '饮用天然矿泉水', '18.9L'],
  ['nongfu-natural-19-reusable', barrel, '农夫山泉', '饮用天然水', '19L'],
  ['wahaha-pure-189-merchant', barrel, '娃哈哈', '饮用纯净水', '18.9L'],
  ['ref-wahaha-pure-189', barrel, '娃哈哈', '饮用纯净水', '18.9L', '包装参考', 'wahaha-pure-189-merchant'],
  ['ref-wahaha-spring-168', barrel, '娃哈哈', '天然泉水', '16.8L', '包装参考'],
  ['wahaha-pure-168-store', barrel, '娃哈哈', '饮用纯净水', '16.8L', '请核对桶标'],
  ['wahaha-natural-store', barrel, '娃哈哈', '饮用天然水', '', '订水页另列 17L，请核对桶标'],
  ['ganten-natural-15-disposable', disposable, '景田', '一次性桶装水', '15L'],
  ['pulisi-spring-45', disposable, '普利思', '磐石天然泉水', '4.5L'],
  ['pulisi-large-handle', disposable, '普利思', '饮用天然泉水（提手装）', '6.5L'],
  ['nongfu-natural-4-disposable', disposable, '农夫山泉', '饮用天然水', '4L'],
  ['laoshan-green-handle', disposable, '崂山', '山泉水（泡茶装）', '3.78L'],
  ['laoshan-pink-single', disposable, '崂山', '珍品矿泉水（提手装）', '5L'],
  ['pulisi-spring-380-single', bottle, '普利思', '磐石天然泉水', '380mL'],
  ['pulisi-spring-550-single', bottle, '普利思', '天然泉水', '550mL'],
  ['pulisi-blue-single', bottle, '普利思', '饮用纯净水', '533mL'],
  ['pulisi-black-tiger-single', bottle, '普利思', '黑虎泉饮用天然泉水', '350mL'],
  ['laoshan-photo-single', bottle, '崂山', '矿泉水（定制标）', ''],
  ['laoshan-turquoise-single', bottle, '崂山', '白花蛇草水（狗年版）', ''],
  ['ganten-mineral-348-single', bottle, '百岁山', '饮用天然矿泉水', '348mL'],
  ['ganten-mineral-570-single', bottle, '百岁山', '饮用天然矿泉水', '570mL'],
  ['nongfu-natural-550-single', bottle, '农夫山泉', '饮用天然水', '550mL'],
  ['nongfu-soda-single', bottle, '农夫山泉', '苏打矿泉水饮品（白桃）', '410mL'],
  ['nongfu-natural-550-24-carton', carton, '农夫山泉', '饮用天然水（箱装）', '550mL×24'],
  ['nongfu-changbaixue-535-24-carton', carton, '农夫山泉', '长白雪（箱装）', '535mL×24'],
  ['wahaha-pure-350-24-carton', carton, '娃哈哈', '饮用纯净水（箱装）', '350mL×24'],
  ['ref-pulisi-spring-550-12', carton, '普利思', '天然泉水（组合装）', '550mL×12', '包装参考'],
  ['ref-pulisi-spring-550-24', carton, '普利思', '深层泉水（箱装）', ['380mL×24', '550mL×24'], '按箱侧标注选规格'],
  ['laoshan-1900-glass', other, '崂山', '1900 矿泉水', ['330mL', '500mL']],
  ['laoshan-packaging-range', other, '崂山', '金矿系列矿泉水', ['330mL', '600mL', '1.5L']],
  ['laoshan-packaging-two', other, '崂山', '矿泉水（定制标双瓶图）', '']
]

const PHOTO_PRESETS = rows.map(([id, group, brand, waterType, size, note, sku]) => {
  const specOptions = Array.isArray(size) ? size : []
  const spec = specOptions.length ? '' : size
  return { id, group, brand, waterType, spec, specOptions, note, sku,
    category: group === barrel ? 1 : 2,
    name: `${brand} ${waterType}`,
    alias: `${brand} ${waterType.replace(/^饮用/, '')}`,
    imageNotice: note || '',
    imageUrl: `/assets/product/library/${id}.webp`,
    imageObjectName: '' }
})

const archivePhotoKey = url => {
  const match = /^\/assets\/product\/library\/(af-catalog-[a-z0-9-]+)\.webp$/.exec(url || '')
  return match ? match[1] : ''
}

const GENERIC_PRODUCT_IMAGES = new Set(['barrel-neutral-template.webp', 'barrel-water.webp'])

function isProductPhoto(path, brokenImages = {}) {
  if (typeof path !== 'string' || !/^(https:\/\/|\/(?!\/))/.test(path) || brokenImages[path]) return false
  const filename = path.split(/[?#]/, 1)[0].split('/').pop()
  return !!filename && !GENERIC_PRODUCT_IMAGES.has(filename)
}

function photoGallery(templates, remote, templateMode, brokenImages = {}) {
  const gallery = templates.filter(template => (templateMode || !template.referenceOnly)
    && isProductPhoto(template.imageUrl, brokenImages)).map(template => ({
    key: template.id, path: template.imageUrl, objectName: template.imageObjectName,
    group: template.group || barrel, label: template.name,
    specLabel: template.spec || (template.specOptions || []).join(' / ') || '规格按实物填写',
    note: template.note || '', photoCount: (template.photos || []).length, referenceOnly: !!template.referenceOnly
  }))
  return gallery
}

module.exports = { PHOTO_PRESETS, GROUPS, photoGallery, archivePhotoKey, isProductPhoto }
