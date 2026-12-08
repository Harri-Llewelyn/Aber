import React, { useId, useState } from 'react'
import { api } from '../../api'
import { useFormCheck } from '../../hooks/useFormCheck'
import { usePendingAction } from '../../hooks/usePendingAction'
import { readSubmodelTemplateFile, AasFileRefusal } from '../../utils/aasReader'
import { templatesUrl } from '../../routes'
import { plural } from '../../utils/format'
import { compareReleases } from '../../utils/idtaTemplates'
import { SOURCE_FORMAT_LABELS } from '../../utils/siteVocabulary'
import { ActionButton } from '../common/ActionButton'
import { DropZone } from '../common/DropZone'
import { FieldError, fieldErrorProps } from '../common/FieldError'
import { IconPlus } from '../common/Icons'
import { Modal } from '../common/Modal'
import { RequiredMark } from '../common/RequiredMark'

/** The longest text each field takes: site_templates' CHECKs. */
const LIMITS = Object.freeze({ name: 200, number: 100, version: 100 })

/** The day a release was added, as add_site_template() names it: its UTC date. */
const addedOn = (row) => String(row.added_at).slice(0, 10)

/**
 * Why a template the file holds cannot be added, in the words add_site_template() (0353, 0371) refuses it with,
 * or null: an id Aber seeds. `elements` are every template's rows, as the Templates tab has them. One the site
 * added takes a later release (releaseProblem()).
 */
export function heldProblem(templateId, elements) {
  const seeded = (elements || []).find(e => e.template_id === templateId && !e.site_template_id)
  if (seeded) return `Aber already holds this template, as ${seeded.template_name} ${seeded.template_version}. The Templates tab lists it.`
  return null
}

/**
 * Why `version` cannot be added as a later release of `held`, the site's template with the file's id, in the words
 * add_site_template() (0371) refuses it with, or null: a release the site holds, the one the template is at or an
 * earlier one (`releases`, site_template_releases' rows), or one whose numbers come before the one it is at.
 */
export function releaseProblem(held, version, releases) {
  if (!held || !version) return null
  const same = [held, ...(releases || []).filter(r => r.template_id === held.template_id)].find(r => r.version === version)
  if (same) {
    return `This site holds this release of the template already, as ${same.name} ${same.version} (added on ${addedOn(same)}). A later release has another version.`
  }
  if (compareReleases(version, held.version) < 0) {
    return `Release ${version} comes before ${held.version}, the release of ${held.name} this site holds. Only a later release is added.`
  }
  return null
}

/**
 * Add Template: read a submodel template from an AAS file, show what it holds before anything is written,
 * name it, and hand its rows to `add_site_template()`, which checks every element again. The file is read by
 * the one AAS reader (utils/aasReader.js) and its template by the reader the seeded templates are generated
 * with (utils/submodelTemplate.js), which refuses a file it does not read with the element it stops at. Import
 * Vocabulary's dialog is the model.
 *
 * The name, IDTA number and version start as the file suggests them. A template Aber seeds is said at once. A
 * template the site added takes a later release: the dialog says which release it revises, and a release the
 * site holds, or an earlier one, is said at the version. `releases` are site_template_releases' rows. Once the
 * database has stored it the dialog toasts, with a link to the Templates tab, and calls
 * `onAdded({ id, template_id, elements, revises })`. A refusal stays in the dialog, as it was worded.
 */
export function AddTemplateModal({ elements = [], siteTemplates = [], releases = [], showToast, onAdded, onClose }) {
  const uid = useId()
  const [fileName, setFileName] = useState(null)
  const [reading, setReading] = useState(false)
  const [preview, setPreview] = useState(null)
  const [fileProblem, setFileProblem] = useState(null)
  const [name, setName] = useState('')
  const [number, setNumber] = useState('')
  const [version, setVersion] = useState('')
  const [error, setError] = useState(null)
  const [pending, runAdd] = usePendingAction()

  const choose = async (file) => {
    setFileName(file.name); setReading(true); setPreview(null); setFileProblem(null); setError(null)
    try {
      const read = await readSubmodelTemplateFile(file)
      setPreview(read)
      setName(read.name); setNumber(read.number); setVersion(read.version)
    } catch (err) {
      setFileProblem(err instanceof AasFileRefusal ? err.reason : (err.message || 'The file could not be read.'))
    } finally {
      setReading(false)
    }
  }

  const held = preview ? heldProblem(preview.templateId, elements) : null
  // The site's template the file is a later release of, which the release it is at goes beside.
  const revises = preview ? (siteTemplates || []).find(t => t.template_id === preview.templateId) ?? null : null
  const versionProblem = held ? null : releaseProblem(revises, version.trim(), releases)
  const top = preview ? preview.rows.filter(r => r.parent_path === null).length : 0

  const check = useFormCheck({
    file: {
      id: `${uid}-file`,
      missing: !preview && (reading ? 'Reading the file…' : 'Choose a file to add.'),
      wrong: fileProblem || held,
    },
    name: { id: `${uid}-name`, missing: !name.trim() && 'Give the template a name.' },
    version: { id: `${uid}-version`, missing: !version.trim() && 'Give its version.', wrong: versionProblem },
  })

  const confirm = () => runAdd(async () => {
    setError(null)
    try {
      const described = {
        template_id: preview.templateId,
        name: name.trim(),
        ...(number.trim() ? { number: number.trim() } : {}),
        version: version.trim(),
        source_format: preview.format,
        sha256: preview.sha256
      }
      const result = await api.addSiteTemplate(described, preview.rows)
      showToast?.(
        `Template '${described.name} ${described.version}' added${result.revises ? `, a later release of ${result.revises}` : ''}: ${plural(result.elements, 'element')}`,
        'success', { to: templatesUrl() }
      )
      onAdded(result)
    } catch (err) {
      setError(err.message)
    }
  })

  return (
    <Modal
      title="Add Template"
      icon={<IconPlus size={18} />}
      size="md"
      busy={pending}
      onClose={onClose}
      lead="Read a submodel template from an AAS file, or a later release of one this site added, and keep it beside the ones Aber seeds. Nothing is written until you add it."
      problem={check.problem}
      error={error}
      dismiss="Cancel"
      footer={
        <ActionButton className="btn btn-primary" pending={pending} pendingLabel="Adding…" onClick={() => check.press(confirm)}>
          Add Template
        </ActionButton>
      }
    >
      <div className="form-group">
        <label className="form-label" id={`${uid}-file-label`} htmlFor={`${uid}-file`}>File <RequiredMark /></label>
        <DropZone
          id={`${uid}-file`}
          labelledBy={`${uid}-file-label`}
          required
          prompt="Drop an AAS file here, or click to choose one"
          hint="An .aasx package, or an AAS JSON or XML environment, up to 25 MB."
          note="It holds one submodel of kind Template. Its IEC CDD and ECLASS texts are left out."
          accept=".aasx,.json,.xml,application/json,text/xml,application/xml"
          kinds="an .aasx, .json or .xml file"
          onFile={choose}
          fileName={fileName}
          busy={reading && 'Reading the file…'}
          error={check.errors.file}
          disabled={pending}
          testId="template-file"
        />
      </div>

      {preview && (
        <div className="form-group site-import-preview" role="group" aria-label="What the File Holds">
          <div className="form-label">What the File Holds</div>
          <dl className="site-import-facts">
            <dt>Format</dt>
            <dd>{SOURCE_FORMAT_LABELS[preview.format] || preview.format}</dd>
            <dt>Template ID</dt>
            <dd className="mono">{preview.templateId}</dd>
            <dt>Elements</dt>
            <dd>
              <strong>{plural(preview.rows.length, 'element')}</strong>
              {top === preview.rows.length ? ', all at the top.' : `, ${top} at the top and the rest inside them.`}
            </dd>
            <dt>IEC CDD and ECLASS texts</dt>
            <dd>{preview.dictionaryTexts === 0 ? 'None.' : `${preview.dictionaryTexts} left out. The ids stay.`}</dd>
            {revises && !held && (
              <>
                <dt>Release</dt>
                <dd>
                  A later release of {revises.name} {revises.version}, which this site added on {addedOn(revises)}.
                  The versions built from {revises.version} keep it. A new schema, or a draft moved to the
                  template, is built from this one.
                </dd>
              </>
            )}
          </dl>
        </div>
      )}

      <div className="form-group">
        <label className="form-label" htmlFor={`${uid}-name`}>Name <RequiredMark /></label>
        <input
          id={`${uid}-name`} className="form-control" value={name} maxLength={LIMITS.name}
          placeholder="Asset Interfaces Description" aria-required="true" disabled={pending}
          onChange={e => setName(e.target.value)}
          {...fieldErrorProps(check.errors.name, `${uid}-name-error`, `${uid}-name-hint`)}
        />
        <div className="form-hint" id={`${uid}-name-hint`}>What the Templates tab and Build Schema from Template call it.</div>
        <FieldError id={`${uid}-name-error`} error={check.errors.name} />
      </div>

      <div className="form-group">
        <label className="form-label" htmlFor={`${uid}-version`}>Version <RequiredMark /></label>
        <input
          id={`${uid}-version`} className="form-control" value={version} maxLength={LIMITS.version}
          placeholder="1.1.2" aria-required="true" disabled={pending}
          onChange={e => setVersion(e.target.value)}
          {...fieldErrorProps(check.errors.version, `${uid}-version-error`)}
        />
        <FieldError id={`${uid}-version-error`} error={check.errors.version} />
      </div>

      <div className="form-group">
        <label className="form-label" htmlFor={`${uid}-number`}>IDTA Number</label>
        <input
          id={`${uid}-number`} className="form-control" value={number} maxLength={LIMITS.number}
          placeholder="IDTA 02017" disabled={pending}
          onChange={e => setNumber(e.target.value)}
          aria-describedby={`${uid}-number-hint`}
        />
        <div className="form-hint" id={`${uid}-number-hint`}>Leave it empty for a template IDTA did not publish.</div>
      </div>
    </Modal>
  )
}
