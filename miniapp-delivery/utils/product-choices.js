const { WATER_PRODUCT_TEMPLATES, matchingCatalogProducts, catalogSpec } = require('./water-product-templates')
const { archivePhotoKey, isProductPhoto } = require('./product-photo-presets')
const ARCHIVE_PRESETS = require('./archive-product-presets')
// 仅审核清单中的 SKU 可作为平台模板；不从历史图库或服务端旧商品补充条目。
const APPROVED_IDS = new Set(ARCHIVE_PRESETS.map(row => row.id))
const legacyBarrelMetadata = new Map(WATER_PRODUCT_TEMPLATES.map(row => [row.id, row]))

const DIRECTORY_BRANDS = ['普利思', '娃哈哈', '农夫山泉']
const brandRank = brand => {
  const index = DIRECTORY_BRANDS.indexOf(brand)
  return index < 0 ? DIRECTORY_BRANDS.length : index
}

// Keep fast local thumbnails, but save a durable verified object key when the server has one.
function connectArchivePhotos(row, presets) {
  if (row.referenceOnly) return row
  const key = archivePhotoKey(row.imageUrl)
  const remote = presets.find(item => {
    if (!item || item.key !== key || typeof item.path !== 'string' || !item.path.startsWith('https://')) return false
    const objectName = typeof item.objectName === 'string' ? item.objectName : ''
    const base = 'public/catalog/archive-20261121/' + key + '-'
    return objectName.startsWith(base) && /^[0-9a-f]{12}\.webp$/.test(objectName.slice(base.length))
  })
  return remote ? { ...row, imageObjectName: remote.objectName } : row
}

function publishedTemplates(presets = []) {
  return ARCHIVE_PRESETS.filter(row => !row.referenceOnly && !row.catalogDataOnly && row.spec && row.imageUrl)
    .map(row => connectArchivePhotos({ ...legacyBarrelMetadata.get(row.id), ...row, specOptions: [] }, presets))
}

const distinct = values => [...new Set(values)].sort()
// 组合装必须保留包装单位；同容量、同瓶数的袋装和箱装不是同一款。
const capacity = spec => String(spec || '').replace(/\s+/g, '').toLowerCase().replace(/[x*×]/g, '×').replace(/\/[桶瓶]$/, '')
const sameModel = (template, product) => matchingCatalogProducts({ ...template, spec: catalogSpec(product) }, [product]).length === 1
const sameSpec = (template, row) => template.spec && capacity(catalogSpec(row)) === capacity(template.spec)
const publicTemplateMatches = (template, list) => list.filter(row => sameSpec(template, row) && sameModel(template, row))
  .sort((a, b) => Number(!!b.selected) - Number(!!a.selected) || Number(a.id) - Number(b.id))

function catalogChoices(products, templates, brokenImages = {}) {
  const publicProducts = products.filter(row => !row.ownerStationId && row.status === 1 && String(row.name || '').trim())
  const choices = []
  for (const template of templates) {
    if (!APPROVED_IDS.has(template.id) || template.referenceOnly || template.catalogDataOnly) continue
    const row = publicTemplateMatches(template, publicProducts)[0]
    const hasApprovedPhoto = isProductPhoto(template.imageUrl, brokenImages)
    if (!hasApprovedPhoto) continue
    choices.push({
      brand: template.brand, model: template.waterType, spec: row ? String(row.spec || template.spec).trim() : template.spec,
      sourceSpec: template.spec, category: template.category,
      label: template.name, ...(row ? { productId: row.id, selected: !!row.selected } : { templateId: template.id }),
      description: template.description, archiveNote: template.archiveNote, imageUrl: template.imageUrl,
      recommendedPrice: template.recommendedPrice || null,
      localCover: template.imageUrl, photoKey: template.photos ? template.id : '', imageNotice: template.imageNotice
    })
  }
  return choices
}

function choiceState(rows, brand = '', model = '', spec = '') {
  const brands = ['', ...distinct(rows.map(row => row.brand))]
  if (!brands.includes(brand)) brand = ''
  const brandRows = rows.filter(row => row.brand === brand)
  const models = ['', ...distinct(brandRows.map(row => row.model))]
  if (!models.includes(model)) model = ''
  const modelRows = brandRows.filter(row => row.model === model)
  const specs = ['', ...distinct(modelRows.map(row => row.spec))]
  if (!specs.includes(spec)) spec = ''
  const matching = modelRows.filter(row => row.spec === spec)
  return { brands: ['请选择', ...brands.slice(1)], models: ['请选择', ...models.slice(1)], specs: ['请选择', ...specs.slice(1)],
    brandIndex: brands.indexOf(brand), modelIndex: models.indexOf(model), specIndex: specs.indexOf(spec), brand, model, spec,
    item: matching.length === 1 ? matching[0] : null, ambiguous: matching.length > 1 }
}

const PACKAGING = [
  { value: '', label: '全部' },
  { value: 'barrel', label: '桶装' },
  { value: 'bottle', label: '瓶装' }
]
const DIRECTORY_FACETS = [
  { key: 'brand', label: '品牌' },
  { key: 'volume', label: '单瓶 / 单桶容量' },
  { key: 'waterType', label: '水种' }
]

const packQuantity = /[×*x]\s*\d/i

function packagingOf(choice) {
  if (choice.packaging) return ['carton', 'bundle'].includes(choice.packaging) ? 'bottle' : choice.packaging
  if (Number(choice.category) === 1) return 'barrel'
  if (Number(choice.category) !== 2) return 'other'
  if (!packQuantity.test(choice.spec) && /桶装/.test(choice.label)) return 'barrel'
  return 'bottle'
}

function volumeInMl(spec) {
  const match = /(\d+(?:\.\d+)?)\s*(ml|l)\b/i.exec(spec)
  return match ? Number(match[1]) * (match[2].toLowerCase() === 'l' ? 1000 : 1) : 0
}

function waterTypeOf(choice) {
  const text = `${choice.model} ${choice.label}`
  if (/饮品|蛇草水/.test(text)) return '其他水饮'
  if (/纯净水/.test(text)) return '纯净水'
  if (/矿泉水/.test(text)) return '矿泉水'
  if (/泉水/.test(text.replace(choice.brand, ''))) return '泉水'
  if (/天然水/.test(text)) return '天然水'
  if (/包装饮用水/.test(text)) return '包装饮用水'
  return ''
}

function directoryState(choices, filters, keyword) {
  const rows = choices.map(choice => {
    const packaging = packagingOf(choice)
    const milliliters = volumeInMl(choice.spec)
    const volume = milliliters >= 1000 ? `${milliliters / 1000}L` : milliliters ? `${milliliters}mL` : ''
    const packageIndex = packaging === 'other' ? PACKAGING.length : PACKAGING.findIndex(item => item.value === packaging)
    // The verified spec has its own line; keep the original label for search, preview and writes.
    const displayName = choice.spec ? choice.label
      .replace(/\d+(?:\.\d+)?\s*(?:mL|L)(?:\s*[×x*]\s*\d+\s*(?:[瓶桶]\s*[/／]\s*[箱包])?)?/ig, '')
      .replace(/\s*[×x*]\s*\d+\b/g, '')
      .replace(/\s+(?:塑膜装|箱装)$/, '')
      .replace(/\s+/g, ' ').trim() || choice.label : choice.label
    return { ...choice, displayName, packaging, packageIndex, packageLabel: PACKAGING[packageIndex]?.label || '',
      volume, waterType: waterTypeOf(choice),
      key: choice.productId ? `product-${choice.productId}` : `template-${choice.templateId}-${choice.spec}` }
  }).sort((left, right) => left.packageIndex - right.packageIndex
    || brandRank(left.brand) - brandRank(right.brand) || left.brand.localeCompare(right.brand, 'zh-CN')
    || volumeInMl(left.spec) - volumeInMl(right.spec) || left.label.localeCompare(right.label, 'zh-CN'))
  const brandTotals = new Map()
  for (const row of rows) {
    const brand = row.brand || '其他品牌'
    brandTotals.set(brand, (brandTotals.get(brand) || 0) + 1)
  }
  const keywords = (keyword || '').toLowerCase().trim().split(/\s+/).filter(Boolean)
  const matched = rows.filter(row => {
    const unit = /[/／]箱|整箱|箱装/.test(`${row.spec} ${row.label}`) ? '箱装'
      : /[/／]包|塑膜|组合装/.test(`${row.spec} ${row.label}`) ? '组合装 整包' : ''
    const text = [row.label, row.brand, row.model, row.spec, row.packageLabel, row.packageLabel && `${row.packageLabel}水`, unit, row.volume].join(' ').toLowerCase()
    return keywords.every(word => text.includes(word))
      && DIRECTORY_FACETS.every(({ key }) => !filters[key] || filters[key] === row[key])
  })
  const groups = PACKAGING.map(group => ({ ...group, count: group.value ? matched.filter(row => row.packaging === group.value).length : matched.length }))
  const facets = DIRECTORY_FACETS.map(facet => {
    const values = distinct(rows.map(row => row[facet.key]).filter(Boolean))
    if (facet.key === 'volume') values.sort((left, right) => volumeInMl(left) - volumeInMl(right))
    return { ...facet, values }
  }).filter(facet => facet.values.length)
  const selected = facets.filter(facet => filters[facet.key])
    .map(facet => ({ field: facet.key, value: filters[facet.key] }))
  const visible = filters.packaging ? matched.filter(row => row.packaging === filters.packaging) : matched
  const sections = []
  for (const item of visible) {
    let section = sections[sections.length - 1]
    const brand = item.brand || '其他品牌'
    if (!section || section.brand !== brand || section.packaging !== item.packaging) {
      const brandSlug = Array.from(brand, char => char.codePointAt(0).toString(16)).join('-')
      section = { brand, packaging: item.packaging, anchor: `dir-${item.packaging}-${brandSlug}`, totalCount: brandTotals.get(brand), items: [] }
      sections.push(section)
    }
    section.items.push(item)
  }
  const brands = [{ value: '', label: '全部品牌' },
    ...[...brandTotals.keys()].filter(brand => brand !== '其他品牌')
      .sort((a, b) => brandRank(a) - brandRank(b) || a.localeCompare(b, 'zh-CN'))
      .map(brand => ({ value: brand, label: brand }))]
  return { groups, brands, facets, selected, total: rows.length, visible, sections }
}

function directoryChoices(products, templates) {
  return catalogChoices(products, templates).map(choice => {
    const spec = choice.sourceSpec || choice.spec
    // The approved master is a transparent WebP; never fall back to an opaque thumbnail.
    return { ...choice, spec, description: directoryDescription(choice, spec), thumbUrl: choice.imageUrl }
  })
}

function directoryDescription(choice, spec) {
  const description = String(choice.description || '').trim()
  if (description && !description.startsWith('商品示意图')) return description
  const note = String(choice.archiveNote || '').split(/[。！？\r\n]/).map(text => text.trim()).find(text => text
    && !/押金|价格|报价|优惠|金额|￥|¥|赠品|待核/.test(text))
  if (note) return note + '。'
  const pack = /(?:^|[×*x])\s*(\d+)\s*(瓶|桶|支)\s*[/／]\s*(箱|包|件)/i.exec(spec)
  if (pack) return `按${pack[3]}销售，每${pack[3]}${pack[1]}${pack[2]}。`
  if (packagingOf({ ...choice, spec }) !== 'barrel') return ''
  if (/一次性/.test(choice.label)) return '一次性大桶包装。'
  if (Number(choice.category) === 1) return '周转桶包装，按桶供应。'
  return '大容量桶装，按桶供应。'
}

module.exports = { publishedTemplates, catalogChoices, choiceState, publicTemplateMatches, directoryState, directoryChoices }
