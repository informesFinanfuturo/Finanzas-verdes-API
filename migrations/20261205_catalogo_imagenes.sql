CREATE TABLE public.catalogo_imagen_fuente (
    id_proveedor integer PRIMARY KEY REFERENCES public.proveedor(id_proveedor) ON DELETE RESTRICT,
    autorizado boolean NOT NULL DEFAULT false,
    actualizado_en timestamptz NOT NULL DEFAULT now(),
    referencia text NOT NULL CHECK (length(referencia) BETWEEN 1 AND 300),
    CONSTRAINT catalogo_imagen_fuente_ck CHECK (id_proveedor IN (5,6))
);
CREATE TABLE public.catalogo_imagen_externa (
    id_item integer PRIMARY KEY REFERENCES public.item_catalogo(id_item) ON DELETE RESTRICT,
    url_producto text NOT NULL CHECK (length(url_producto) BETWEEN 1 AND 2048),
    urls text[] NOT NULL,
    miniaturas bytea[] NOT NULL,
    imagenes bytea[] NOT NULL,
    actualizado_en timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT catalogo_imagen_arrays_ck CHECK (
      cardinality(urls) BETWEEN 1 AND 4 AND cardinality(urls)=cardinality(miniaturas)
      AND cardinality(urls)=cardinality(imagenes)
      AND array_ndims(urls)=1 AND array_ndims(miniaturas)=1 AND array_ndims(imagenes)=1
      AND array_lower(urls,1)=1 AND array_lower(miniaturas,1)=1 AND array_lower(imagenes,1)=1
      AND array_position(urls,NULL) IS NULL AND array_position(miniaturas,NULL) IS NULL
      AND array_position(imagenes,NULL) IS NULL
    )
);
