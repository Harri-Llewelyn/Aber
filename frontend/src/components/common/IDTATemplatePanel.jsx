import React from 'react'
import {
  IDTA_ATTRIBUTION, IDTA_LICENCE_URL, TEMPLATES_LABEL, cardinalityLabel, elementDepth, elementKey, elementName,
  elementTooltip, elementType, templateReleases, templateSections
} from '../../utils/idtaTemplates'
import { formatDateTime } from '../../utils/format'
import CopyableId from './CopyableId'
import { ActionButton } from './ActionButton'
import { IconFileCode, IconPlus, IconTrash } from './Icons'
import { RecordChip } from './RecordChip'
import { RouteLink } from './RouteLink'
import { TagList } from './TagList'
import { schemaFromTemplateUrl, schemaUrl, schemasBuiltFromTemplateUrl } from '../../routes'

/** How many versions a release lists as chips before "and N more", which opens them all on the Schemas page. */
const VERSIONS_SHOWN = 4

/**
 * A template's releases, the one it is at first, each with the schema versions built from it as chips that open
 * them (templateReleases()). A template with one release says only what is built from it, and nothing when
 * nothing is: that is the norm. An earlier release of a site's template says when it was replaced, and that
 * nothing is built from it where nothing is.
 */
function TemplateReleases({ template, releases }) {
  const several = releases.length > 1
  if (!several && releases[0].versions.length === 0) return null
  const built = (release) => (release.versions.length === 0
    ? <span className="cell-meta">No schema version is built from it.</span>
    : (
      <TagList
        limit={VERSIONS_SHOWN}
        more={{
          to: schemasBuiltFromTemplateUrl(template.id),
          title: `Open every schema version built from ${template.name} on the Schemas page`,
          noun: 'schema versions'
        }}
        tags={release.versions.map(s => ({
          key: s.schema_uuid,
          label: `${s.lineage_name} v${s.version}`,
          chip: <RecordChip kind="schemas" to={schemaUrl(s.schema_uuid)} name={`${s.lineage_name} v${s.version}`} />
        }))}
      />
    ))
  return (
    <dl className="template-releases">
      {releases.map(release => (
        <React.Fragment key={release.version}>
          <dt>
            {!several ? 'Built from it' : release.current
              ? <>Release <span className="mono">{release.version}</span>, the one it is at</>
              : <>Release <span className="mono">{release.version}</span>, replaced on {formatDateTime(release.replacedAt)}</>}
          </dt>
          <dd>{built(release)}</dd>
        </React.Fragment>
      ))}
    </dl>
  )
}

/**
 * Who added a template the site holds and when, and its Remove: the act on it that is the Administrator's.
 * `addedBy(id)` draws the person, as the Imported tab draws who imported a file.
 */
function SiteTemplateAbout({ template, addedBy, onRemove, canManage, deniedTitle }) {
  return (
    <>
      {/* Each a flex item of the line, so the person's chip stays on it. */}
      <span>Added by</span>
      {addedBy ? addedBy(template.added_by) : <span>someone</span>}
      <span>on {formatDateTime(template.added_at)}.</span>
      <ActionButton
        className="btn btn-danger btn-danger-reveal btn-sm"
        permitted={canManage}
        deniedTitle={deniedTitle}
        title="Remove this template and its elements from this site"
        onClick={() => onRemove?.(template)}
      >
        <IconTrash size={12} /> Remove Template
      </ActionButton>
    </>
  )
}

/**
 * A template's elements, a row each, in the template's order: the name stepped in under the element it is
 * inside, its type, how many its parent holds, its semantic id and the further ones, and under the name what
 * the template says of it and the example it gives. `sr-only` says in words what the step shows. Over them,
 * the template's id, and for one the site added who added it and its Remove (`site`).
 */
function TemplateElements({ template, items, onNotify, site = null, releases = null }) {
  return (
    <>
      <p className="template-about">
        Template id <CopyableId value={template.id} label="template id" onNotify={onNotify} truncate="start" />
        {site}
      </p>
      {releases}
      <ul className="template-elements">
        {items.map(({ id, name, element }) => (
          <li key={id} className="template-element" style={{ '--template-depth': elementDepth(element) }}>
            <div className="template-element-name">
              <span className="mono">{name}</span>
              {element.parent_path && <span className="sr-only">, inside {element.parent_path}</span>}
              {element.definition && <p>{element.definition}</p>}
              {element.example_value && <p>Example: <span className="mono">{element.example_value}</span></p>}
            </div>
            <span className="cell-meta">{elementType(element)}</span>
            <span className="cell-meta">{cardinalityLabel(element)}</span>
            <span className="template-element-id">
              {element.semantic_id
                ? <CopyableId
                    value={element.semantic_id}
                    label={`semantic id (${element.semantic_id_type})`}
                    onNotify={onNotify}
                    truncate="start"
                  />
                : <span className="cell-meta">—</span>}
              {(element.supplemental_semantic_ids || []).map(further => (
                <span key={further} className="template-element-further">
                  <span className="cell-meta">further</span>
                  <CopyableId value={further} label="further semantic id" onNotify={onNotify} truncate="start" />
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </>
  )
}

/**
 * A template's act, at the end of its heading: Build Schema, a link to Build Schema from Template on the
 * Schemas page with the template chosen. A role that may not build a schema sees it greyed, with why.
 */
function BuildSchemaAction({ template, deniedTitle }) {
  const label = <><IconFileCode size={12} /> Build Schema</>
  if (deniedTitle) {
    return <ActionButton className="btn btn-ghost btn-sm vocab-section-action" permitted={false} deniedTitle={deniedTitle}>{label}</ActionButton>
  }
  return (
    <RouteLink
      className="btn btn-ghost btn-sm vocab-section-action"
      to={schemaFromTemplateUrl(template.id)}
      title={`Open Build Schema from Template on the Schemas page, with ${template.name} ${template.version} chosen`}
    >
      {label}
    </RouteLink>
  )
}

/**
 * The Templates tab of the Vocabulary page: the submodel templates Aber holds, one section each, with every
 * element under the one it is inside. The seeded IDTA templates come first, then those the site added, each
 * marked "added here" after its count, the exception a seeded one is not. It is for looking up: nothing here
 * starts a metric. A template's Build Schema opens Build Schema from Template with it chosen, where Use on
 * another tab starts a catalog metric; `deniedTitle` says why a role may not. A search keeps what a matching element is inside, so it is shown
 * where it belongs. The tab credits IDTA under CC BY 4.0, as the licence asks.
 *
 * `siteTemplates` are the site's rows of site_templates. Add Template (`onAdd`) and a template's Remove
 * (`onRemove`) are the Administrator's (`canManage`, or `manageDeniedTitle` says who may). Add Template adds
 * a later release of a template the site added too. A template the site added whose id a later release seeds
 * is listed "set aside", with no elements, so it can be removed.
 *
 * Each template names the schema versions built from it (`schemas`), and a site's template with earlier
 * releases (`releases`, site_template_releases' rows) lists each, with the versions built from it.
 */
export function idtaTemplateTab({
  elements, siteTemplates = [], releases = [], schemas = [], onNotify, deniedTitle = null, canManage = false,
  manageDeniedTitle = null, onAdd, onRemove, addedBy
}) {
  const siteById = new Map(siteTemplates.map(t => [t.id, t]))
  const held = new Set((elements || []).map(e => e.template_id))
  const sections = templateSections(elements).map(s => ({
    ...s,
    ...(s.template.site ? { detail: 'added here' } : {}),
    items: s.entries.map(element => ({
      id: elementKey(element.template_id, element.path), name: elementName(element), element
    }))
  }))
  const aside = siteTemplates
    .filter(t => held.has(t.template_id) && !sections.some(s => s.template.site === t.id))
    .map(t => ({
      key: `site-aside:${t.id}`,
      title: `${t.name} ${t.version}`,
      hint: 'Aber seeds a template with this id since an upgrade, so the seeded one is the template. This copy is set aside.',
      template: { id: t.template_id, name: t.name, number: t.number, version: t.version, site: t.id, aside: true },
      detail: 'set aside',
      items: []
    }))
  const items = new Map(sections.flatMap(s => s.items).map(item => [item.id, item]))
  const about = (section) => {
    const row = siteById.get(section.template.site)
    return row && <SiteTemplateAbout template={row} addedBy={addedBy} onRemove={onRemove} canManage={canManage} deniedTitle={manageDeniedTitle} />
  }

  return {
    id: TEMPLATES_LABEL,
    label: TEMPLATES_LABEL,
    hint: 'Submodel templates: the elements an Asset Administration Shell submodel of that kind holds, how many of each, and the semantic id each carries. IDTA\'s are seeded, and an Administrator adds others.',
    subtitle: 'What each submodel template asks a submodel to hold, not what a device publishes.',
    searchPlaceholder: 'Search template elements…',
    sections: [...sections, ...aside],
    tooltipFor: item => elementTooltip(item.element),
    idFor: item => (item.element.semantic_id ? { label: 'Semantic ID', value: item.element.semantic_id } : null),
    searchTextFor: item => [...(item.element.supplemental_semantic_ids || []), elementType(item.element)].join(' '),
    parentOf: item => items.get(elementKey(item.element.template_id, item.element.parent_path)),
    renderItems: section => (section.template.aside
      ? <p className="template-about">{section.hint}{' '}{about(section)}</p>
      : <TemplateElements
          template={section.template}
          items={section.items}
          onNotify={onNotify}
          site={about(section)}
          releases={<TemplateReleases template={section.template} releases={templateReleases(section.template, releases, schemas)} />}
        />),
    actionFor: section => !section.template.aside && <BuildSchemaAction template={section.template} deniedTitle={deniedTitle} />,
    actions: (
      <ActionButton className="btn btn-primary" permitted={canManage} deniedTitle={manageDeniedTitle} onClick={onAdd}>
        <IconPlus size={14} /> Add Template
      </ActionButton>
    ),
    notice: (
      <>
        {IDTA_ATTRIBUTION}{' '}
        <a href={IDTA_LICENCE_URL} target="_blank" rel="noopener noreferrer">CC BY 4.0</a>.
      </>
    )
  }
}
