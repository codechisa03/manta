/** JSX element factory for the guest `manta` module. Elements are plain data until rendered. */

export const MANTA_ELEMENT = Symbol.for('manta.declarative.element')
export const Fragment = Symbol.for('manta.declarative.fragment')

export type MantaProps = Record<string, unknown>
/** Loosely typed on purpose: author-facing prop types live in the published `manta` typings. */
export type MantaComponent = (props: MantaProps) => unknown
export type MantaElementType = string | typeof Fragment | MantaComponent

export type MantaElement = {
  readonly $$typeof: typeof MANTA_ELEMENT
  readonly type: MantaElementType
  readonly props: MantaProps
  readonly key: string | undefined
}

export function isMantaElement(value: unknown): value is MantaElement {
  return (
    typeof value === 'object' &&
    value !== null &&
    '$$typeof' in value &&
    value.$$typeof === MANTA_ELEMENT
  )
}

function createElement(type: MantaElementType, props: MantaProps, key: unknown): MantaElement {
  return Object.freeze({
    $$typeof: MANTA_ELEMENT,
    type,
    props,
    key: key === undefined || key === null ? undefined : String(key)
  })
}

/** Automatic runtime (`jsx`/`jsxs`/`jsxDEV`): children arrive inside `props`. */
export function jsx(type: MantaElementType, props: MantaProps | null, key?: unknown): MantaElement {
  const { key: propKey, ...rest } = props ?? {}
  return createElement(type, rest, key ?? propKey)
}

/** Classic runtime (`h`, `jsxFactory`): children arrive as trailing arguments. */
export function h(
  type: MantaElementType,
  props: MantaProps | null,
  ...children: unknown[]
): MantaElement {
  const { key, ...rest } = props ?? {}
  if (children.length > 0) {
    rest.children = children.length === 1 ? children[0] : children
  }
  return createElement(type, rest, key)
}
