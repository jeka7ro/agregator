import React, { useEffect, useState } from 'react'
import { X, Utensils, Loader2 } from 'lucide-react'
import { useLanguage } from '../lib/LanguageContext'
import { getProductImage } from '../lib/productImages'
import { API_BASE } from '../lib/api'

const productInfoCache = new Map()

export default function ProductDetailsSheet({ product, brandName = '', currencyLabel = 'RON', onClose }) {
  const { language } = useLanguage()
  const [productDetails, setProductDetails] = useState(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!product) {
      setProductDetails(null)
      setLoading(false)
      return
    }
    const qName = product.rawName || product.product_name || product.name || ''
    const qBrand = brandName || ''
    if (!qName) return
    const cacheKey = `${qBrand.toLowerCase()}|${qName.toLowerCase()}`
    if (productInfoCache.has(cacheKey)) {
      setProductDetails(productInfoCache.get(cacheKey))
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setProductDetails(null)
    fetch(`${API_BASE}/api/catalog/product-info?name=${encodeURIComponent(qName)}&brand=${encodeURIComponent(qBrand)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(json => {
        if (cancelled) return
        const info = json?.found ? json : { found: false }
        productInfoCache.set(cacheKey, info)
        setProductDetails(info)
      })
      .catch(() => {
        if (!cancelled) setProductDetails({ found: false })
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [product, brandName])

  useEffect(() => {
    if (!product) return
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose?.()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [product, onClose])

  if (!product) return null

  const lbl = {
    fallbackTitle: language === 'ru' ? 'Детали блюда' : language === 'en' ? 'Dish Details' : 'Detalii Produs',
    qtyLabel: language === 'ru' ? 'Количество:' : language === 'en' ? 'Quantity:' : 'Cantitate:',
    compositionTitle: language === 'ru' ? 'Состав (iiko)' : language === 'en' ? 'Ingredients (iiko)' : 'Ingrediente (iiko)',
    allergensTitle: language === 'ru' ? 'Аллергены' : language === 'en' ? 'Allergens' : 'Alergeni',
    additivesTitle: language === 'ru' ? 'Добавки (E)' : language === 'en' ? 'Additives' : 'Aditivi (E-uri)',
    modifiersTitle: language === 'ru' ? 'Выбранные модификаторы' : language === 'en' ? 'Selected modifiers' : 'Modificatori selectați',
    noDescInIiko: language === 'ru' ? 'Состав не заполнен в карточке iiko.' : language === 'en' ? 'No composition entered in iiko.' : 'Ingredientele nu sunt completate în fișa iiko.',
    loadingCatalog: language === 'ru' ? 'Загрузка состава из iiko...' : language === 'en' ? 'Loading recipe from iiko...' : 'Se încarcă rețeta din iiko...',
    noImageLbl: language === 'ru' ? 'Нет фото в iiko' : language === 'en' ? 'No image in iiko' : 'Fără imagine în iiko',
    perPortion: language === 'ru' ? 'на порцию' : language === 'en' ? 'per portion' : 'per porție',
    per100g: language === 'ru' ? 'на 100г' : language === 'en' ? 'per 100g' : 'per 100g',
    protLbl: language === 'ru' ? 'Белки' : language === 'en' ? 'Protein' : 'Proteine',
    fatLbl: language === 'ru' ? 'Жиры' : language === 'en' ? 'Fat' : 'Grăsimi',
    carbLbl: language === 'ru' ? 'Углеводы' : language === 'en' ? 'Carbs' : 'Carbohidrați'
  }

  const qty = Number(product.quantity || product.amount || 1)
  const unitPrice = Number(product.price || 0)
  const lineSum = Number(product.totalPrice ?? product.sum ?? (qty * unitPrice))
  const rawGross = unitPrice > 0 ? qty * unitPrice : lineSum
  const hasDiscount = rawGross > lineSum + 0.5
  const discPct = hasDiscount ? Math.round(((rawGross - lineSum) / rawGross) * 100) : 0

  const bigImg = productDetails?.image_url || getProductImage(
    product.rawName || product.product_name || product.name,
    brandName,
    product.image || product.imageUrl || product.imageLinks?.[0]
  )

  return (
    <div
      role="dialog"
      aria-modal="true"
      onClick={onClose}
      className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-5 apple-sheet-backdrop animate-in fade-in duration-150"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="apple-sheet w-full max-w-2xl flex flex-col max-h-[88vh] overflow-hidden"
      >
        {/* HEADER */}
        <div className="apple-sheet-header px-5 py-3.5 flex items-center justify-between gap-3">
          <h3 className="text-[16px] font-semibold text-slate-900 dark:text-white tracking-tight truncate">
            {product.name || product.product_name || lbl.fallbackTitle}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="apple-sheet-close"
          >
            <X size={15} />
          </button>
        </div>

        {/* BODY: LARGE SYRVE PHOTO LEFT + REAL IIKO COMPOSITION/NUTRITION/ALLERGENS RIGHT */}
        <div className="p-5 overflow-y-auto flex-1 custom-scrollbar">
          <div className="flex flex-col md:flex-row gap-5">
            <div className="md:w-5/12 shrink-0">
              {bigImg ? (
                <>
                  <img
                    src={bigImg}
                    alt={product.name || product.product_name}
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      e.currentTarget.style.display = 'none'
                      if (e.currentTarget.nextSibling) e.currentTarget.nextSibling.style.display = 'flex'
                    }}
                    className="w-full aspect-square object-cover rounded-[16px] border border-black/[0.08] dark:border-white/10"
                  />
                  <div className="w-full aspect-square rounded-[16px] apple-inset-card flex-col items-center justify-center text-slate-400 gap-2.5 hidden">
                    <Utensils size={42} className="opacity-40" />
                    <span className="text-xs font-medium text-slate-400">{lbl.noImageLbl}</span>
                  </div>
                </>
              ) : (
                <div className="w-full aspect-square rounded-[16px] apple-inset-card flex flex-col items-center justify-center text-slate-400 gap-2.5">
                  <Utensils size={42} className="opacity-40" />
                  <span className="text-xs font-medium text-slate-400">{lbl.noImageLbl}</span>
                </div>
              )}
            </div>

            <div className="md:w-7/12 flex flex-col justify-between gap-4 text-[13px] min-w-0">
              <div className="space-y-3">
                {loading ? (
                  <div className="py-6 flex items-center gap-2 text-slate-500 dark:text-slate-400 text-[12px]">
                    <Loader2 size={15} className="animate-spin text-[#047857] dark:text-[#10B981]" />
                    <span>{lbl.loadingCatalog}</span>
                  </div>
                ) : (
                  <>
                    {(productDetails?.weight_grams || productDetails?.nutrition?.kcal || productDetails?.code) && (
                      <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                        {productDetails.weight_grams && (
                          <span className="px-2.5 py-1 rounded-full text-[11.5px] font-semibold bg-slate-900/[0.06] dark:bg-white/[0.08] text-slate-800 dark:text-slate-100">
                            {productDetails.weight_grams} g
                          </span>
                        )}
                        {productDetails.nutrition?.kcal && (
                          <span className="px-2.5 py-1 rounded-full text-[11.5px] font-semibold bg-[#047857]/12 text-[#047857] dark:text-[#10B981]">
                            {productDetails.nutrition.kcal} kcal ({productDetails.nutrition.scope === 'portion' ? lbl.perPortion : lbl.per100g})
                          </span>
                        )}
                        {productDetails.code && (
                          <span className="px-2 py-1 rounded-full text-[11px] font-medium bg-black/[0.04] dark:bg-white/[0.06] text-slate-500 dark:text-slate-400">
                            SKU {productDetails.code}
                          </span>
                        )}
                      </div>
                    )}

                    {(productDetails?.composition || product.description) ? (
                      <div className="apple-inset-card p-3.5">
                        <h5 className="font-semibold text-slate-900 dark:text-white mb-1 text-[11.5px]">
                          {lbl.compositionTitle}
                        </h5>
                        <p className="text-slate-700 dark:text-slate-200 leading-relaxed text-[12px] whitespace-pre-line">
                          {productDetails?.composition || product.description}
                        </p>
                      </div>
                    ) : !productDetails?.nutrition && !productDetails?.allergens && !product.ingredients ? (
                      <p className="text-[12px] text-slate-500 dark:text-slate-400">
                        {lbl.noDescInIiko}
                      </p>
                    ) : null}

                    {productDetails?.nutrition && (productDetails.nutrition.proteins_g || productDetails.nutrition.fats_g || productDetails.nutrition.carbs_g) && (
                      <div className="grid grid-cols-3 gap-1.5 tabular-nums">
                        <div className="apple-inset-card px-2.5 py-2 text-center">
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">{lbl.protLbl}</div>
                          <div className="text-[12.5px] font-semibold text-slate-900 dark:text-white">
                            {productDetails.nutrition.proteins_g ?? '—'} g
                          </div>
                        </div>
                        <div className="apple-inset-card px-2.5 py-2 text-center">
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">{lbl.fatLbl}</div>
                          <div className="text-[12.5px] font-semibold text-slate-900 dark:text-white">
                            {productDetails.nutrition.fats_g ?? '—'} g
                          </div>
                        </div>
                        <div className="apple-inset-card px-2.5 py-2 text-center">
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">{lbl.carbLbl}</div>
                          <div className="text-[12.5px] font-semibold text-slate-900 dark:text-white">
                            {productDetails.nutrition.carbs_g ?? '—'} g
                          </div>
                        </div>
                      </div>
                    )}

                    {(productDetails?.allergens || product.ingredients) && (
                      <div className="p-3 rounded-xl border border-amber-500/25 bg-amber-500/[0.07]">
                        <h5 className="font-semibold text-amber-800 dark:text-amber-300 mb-0.5 text-[11.5px]">
                          {lbl.allergensTitle}
                        </h5>
                        <p className="text-amber-900/90 dark:text-amber-200/90 leading-relaxed text-[12px]">
                          {productDetails?.allergens || product.ingredients}
                        </p>
                      </div>
                    )}

                    {productDetails?.additives && (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                        <strong className="font-semibold">{lbl.additivesTitle}:</strong> {productDetails.additives}
                      </div>
                    )}
                  </>
                )}

                {product.modifiers && product.modifiers.length > 0 && (
                  <div className="apple-inset-card p-3.5">
                    <h5 className="font-semibold text-slate-900 dark:text-white mb-1.5 text-[12px]">
                      {lbl.modifiersTitle}
                    </h5>
                    <div className="flex flex-wrap gap-1.5">
                      {product.modifiers.map((m, i) => (
                        <span key={i} className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#047857]/12 text-[#047857] dark:text-[#10B981]">
                          {m}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* PRICE & QUANTITY */}
              <div className="pt-3 border-t border-black/[0.07] dark:border-white/[0.08] flex items-center justify-between gap-3">
                <div className="text-[12px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5 flex-wrap">
                  <span>
                    {lbl.qtyLabel} <strong className="text-slate-900 dark:text-white tabular-nums">{qty}×</strong>
                  </span>
                  {hasDiscount && (
                    <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-400 tabular-nums">
                      -{discPct}%
                    </span>
                  )}
                </div>
                <div className="text-right tabular-nums">
                  {hasDiscount && (
                    <div className="text-[11.5px] line-through text-slate-400 leading-none mb-0.5">
                      {rawGross.toFixed(2)} {currencyLabel}
                    </div>
                  )}
                  <span className="text-[20px] font-bold tracking-tight text-slate-900 dark:text-white">
                    {lineSum.toFixed(2)} {currencyLabel}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
