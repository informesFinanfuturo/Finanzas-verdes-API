CREATE TABLE public.catalogo_imagen_referencia (
    id_item integer PRIMARY KEY REFERENCES public.item_catalogo(id_item) ON DELETE RESTRICT,
    url_producto text NOT NULL CHECK (length(url_producto) BETWEEN 1 AND 2048),
    urls text[] NOT NULL,
    actualizado_en timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT catalogo_imagen_referencia_urls_ck CHECK (
      cardinality(urls) BETWEEN 1 AND 4 AND array_ndims(urls)=1
      AND array_lower(urls,1)=1 AND array_position(urls,NULL) IS NULL
    )
);
