-- 先核实两端小程序均已发布同一批包内资源，再在目标库执行此文件。
-- 只换三张已有预设的图片、补现有明确同款的通用商品图；不写库存、售价、押金、商品状态或本站图片。
SET NAMES utf8mb4;
START TRANSACTION;

UPDATE product_image_library
SET label = '普利思 · 纯净水 16.8L', spec = '16.8L/桶', image_ref = '/assets/product/library/pulisi-purified-168.webp',
    source_sha256 = '87bf702c165d3ebb87d80bd3dfd7d4860f753db83a9f190030d74edd889d71f2', asset_sha256 = 'debce9046a04c4524558ac9258b705bc021be3ff6b2e4861b2e93ee96ea6333c',
    review_note = '官网16.8L循环桶；已按原图统一白底与画幅。'
WHERE image_key = 'pulisi-purified-photo'
  AND image_ref = 'catalog-sample-20261023-pulisi-purified-87bf702c165d.png' AND published = 1;

UPDATE product AS p
JOIN product_image_library AS im ON im.image_key = 'pulisi-purified-photo'
  AND im.published = 1 AND im.image_ref = '/assets/product/library/pulisi-purified-168.webp'
SET p.image_object_name = im.image_ref
WHERE p.owner_station_id IS NULL AND p.category = 1 AND p.brand = '普利思'
  AND LOWER(REGEXP_REPLACE(COALESCE(p.spec, ''), '[[:space:]]', '')) IN ('16.8l','16.8l/桶')
  AND LOWER(REGEXP_REPLACE(p.name, '[[:space:]]', '')) IN ('普利思纯净水', '普利思纯净水16.8l', '普利思纯净水16.8l桶装水', '普利思饮用纯净水', '普利思饮用纯净水16.8l', '普利思饮用纯净水16.8l桶装水')
  AND (p.image_object_name IS NULL OR TRIM(p.image_object_name) = '' OR p.image_object_name IN
       ('catalog-sample-20261023-pulisi-purified-87bf702c165d.png','/assets/product/pulisi-mineral.webp','/assets/product/pulisi-pure.webp'));
SELECT ROW_COUNT() AS purified_product_images_aligned;

UPDATE product_image_library
SET label = '普利思 · 天然泉水 16.8L', spec = '16.8L/桶', image_ref = '/assets/product/library/pulisi-spring-168.webp',
    source_sha256 = 'f576447ab1032b6e82ed6aa68efa4a842dbcc0fd55c8d7eba2448b17fb86bf73', asset_sha256 = 'f981a80c682da61d746457cbcb4be51e9423db9c4e3160e11974a22c409d10b0',
    review_note = '官网16.8L循环桶；已按原图统一白底与画幅。'
WHERE image_key = 'pulisi-spring-photo'
  AND image_ref = 'catalog-sample-20261023-pulisi-spring-f576447ab103.png' AND published = 1;

UPDATE product AS p
JOIN product_image_library AS im ON im.image_key = 'pulisi-spring-photo'
  AND im.published = 1 AND im.image_ref = '/assets/product/library/pulisi-spring-168.webp'
SET p.image_object_name = im.image_ref
WHERE p.owner_station_id IS NULL AND p.category = 1 AND p.brand = '普利思'
  AND LOWER(REGEXP_REPLACE(COALESCE(p.spec, ''), '[[:space:]]', '')) IN ('16.8l','16.8l/桶')
  AND LOWER(REGEXP_REPLACE(p.name, '[[:space:]]', '')) IN ('普利思天然泉水', '普利思天然泉水16.8l', '普利思天然泉水16.8l桶装水', '普利思饮用天然泉水', '普利思饮用天然泉水16.8l', '普利思饮用天然泉水16.8l桶装水')
  AND (p.image_object_name IS NULL OR TRIM(p.image_object_name) = '' OR p.image_object_name IN
       ('catalog-sample-20261023-pulisi-spring-f576447ab103.png','/assets/product/pulisi-spring.webp'));
SELECT ROW_COUNT() AS spring_product_images_aligned;

UPDATE product_image_library
SET label = '普利思 · 天然矿泉水 16.8L', spec = '16.8L/桶', image_ref = '/assets/product/library/pulisi-mineral-168.webp',
    source_sha256 = 'cef12b0ef29af0d5eb3b5a99ec8f9d389b748e54d72467d1db3609380f026d93', asset_sha256 = 'a87e790f10f238573661a183f4e39dfe9225f929fdeeb07ed02b42f333cff793',
    review_note = '官网16.8L循环桶；已按原图统一白底与画幅。'
WHERE image_key = 'pulisi-mineral-photo'
  AND image_ref = 'catalog-sample-20261023-pulisi-mineral-cef12b0ef29a.png' AND published = 1;

UPDATE product AS p
JOIN product_image_library AS im ON im.image_key = 'pulisi-mineral-photo'
  AND im.published = 1 AND im.image_ref = '/assets/product/library/pulisi-mineral-168.webp'
SET p.image_object_name = im.image_ref
WHERE p.owner_station_id IS NULL AND p.category = 1 AND p.brand = '普利思'
  AND LOWER(REGEXP_REPLACE(COALESCE(p.spec, ''), '[[:space:]]', '')) IN ('16.8l','16.8l/桶')
  AND LOWER(REGEXP_REPLACE(p.name, '[[:space:]]', '')) IN ('普利思天然矿泉水', '普利思天然矿泉水16.8l', '普利思天然矿泉水16.8l桶装水', '普利思饮用天然矿泉水', '普利思饮用天然矿泉水16.8l', '普利思饮用天然矿泉水16.8l桶装水')
  AND (p.image_object_name IS NULL OR TRIM(p.image_object_name) = '' OR p.image_object_name IN
       ('catalog-sample-20261023-pulisi-mineral-cef12b0ef29a.png','/assets/product/pulisi-pure.webp','/assets/product/pulisi-mineral.webp'));
SELECT ROW_COUNT() AS mineral_product_images_aligned;

COMMIT;
