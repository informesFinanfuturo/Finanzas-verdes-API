CREATE TABLE public.usuario_mfa (
    id_usuario integer NOT NULL,
    epoch integer NOT NULL,
    enabled boolean NOT NULL,
    sealed_secret text,
    last_step bigint,
    recovery_hashes text[] NOT NULL,
    CONSTRAINT usuario_mfa_pkey PRIMARY KEY (id_usuario),
    CONSTRAINT usuario_mfa_usuario_fk FOREIGN KEY (id_usuario) REFERENCES public.usuario(id_usuario) ON DELETE RESTRICT,
    CONSTRAINT usuario_mfa_epoch_ck CHECK (epoch > 0),
    CONSTRAINT usuario_mfa_estado_ck CHECK (
        (enabled AND sealed_secret IS NOT NULL AND length(sealed_secret) > 0 AND last_step IS NOT NULL AND last_step >= 0 AND cardinality(recovery_hashes) <= 10 AND array_position(recovery_hashes, NULL::text) IS NULL)
        OR (NOT enabled AND sealed_secret IS NULL AND last_step IS NULL AND cardinality(recovery_hashes) = 0)
    )
);
COMMENT ON TABLE public.usuario_mfa IS 'Finanzas Verdes: revision y segundo factor voluntario TOTP v1; secretos cifrados, recuperaciones no reversibles.';
