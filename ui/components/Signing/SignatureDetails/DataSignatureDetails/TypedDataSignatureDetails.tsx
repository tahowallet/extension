import { isProbablyEVMAddress } from "@tallyho/tally-background/lib/utils"
import { EnrichedSignTypedDataRequest } from "@tallyho/tally-background/services/enrichment"
import type { EIP712TypedData } from "@tallyho/tally-background/types"
import React, { ReactElement } from "react"
import { useTranslation } from "react-i18next"
import { capitalize } from "../../../../utils/textUtils"
import SharedAddress from "../../../Shared/SharedAddress"
import SharedIcon from "../../../Shared/SharedIcon"
import DataSignatureDetails from "."
import SafeTransactionSimulation, {
  hasSafeSimulationDetails,
} from "./SafeTransactionSimulation"

function TypedDataFieldValue({ value }: { value: unknown }): ReactElement {
  const { t } = useTranslation("translation")

  if (typeof value === "string" && isProbablyEVMAddress(value)) {
    return (
      <div className="value">
        <SharedAddress address={value} />
        <SharedIcon
          icon="new_tab@2x.png"
          width={16}
          height={16}
          color="var(--green-40)"
          hoverColor="var(--trophy-gold)"
          ariaLabel={t("viewAddressOnBlockExplorer", {
            blockExplorer: "Etherscan",
          })}
          onClick={() => {
            window
              .open(`https://etherscan.io/address/${value}`, "_blank")
              ?.focus()
          }}
        />
        <style jsx>
          {`
            div {
              display: flex;
              column-gap: 5px;
              align-items: center;
              color: var(--green-20);
            }
          `}
        </style>
      </div>
    )
  }

  return (
    <div title={String(value)}>
      {String(value)}
      <style jsx>
        {`
          div {
            color: var(--green-20);
            margin-left: 10px;
            overflow: hidden;
            text-overflow: ellipsis;
          }
        `}
      </style>
    </div>
  )
}

type TypedDataTypes = EIP712TypedData["types"]

/**
 * Returns the EIP-712 type of a struct's field, or of an array's entries when
 * the struct type is an array type such as Person[].
 */
function fieldTypeName(
  types: TypedDataTypes | undefined,
  structType: string | undefined,
  field: string,
): string | undefined {
  if (structType === undefined) {
    return undefined
  }
  const arrayMatch = /^(.*)\[\d*\]$/.exec(structType)
  if (arrayMatch) {
    return arrayMatch[1]
  }
  return types?.[structType]?.find(({ name }) => name === field)?.type
}

function isNestedValue(
  value: unknown,
): value is Record<string, unknown> | unknown[] {
  return typeof value === "object" && value !== null
}

type TypedDataFieldsProps = {
  fields: Record<string, unknown> | unknown[]
  structType?: string
  types?: TypedDataTypes
}

/**
 * Lists a struct's fields or an array's entries. A field that holds a struct
 * or an array renders as an open disclosure with its own fields indented
 * under it, so every value being signed is on screen unless the user folds
 * it away.
 */
function TypedDataFields({
  fields,
  structType,
  types,
}: TypedDataFieldsProps): ReactElement {
  const { t } = useTranslation()

  const entries = Array.isArray(fields)
    ? fields.map((value, index) => [String(index + 1), value] as const)
    : Object.entries(fields)

  if (entries.length === 0) {
    return <div className="empty">{t("signing.empty")}</div>
  }

  return (
    <>
      {entries.map(([key, value]) => {
        const label = Array.isArray(fields) ? key : capitalize(key)
        const childType = fieldTypeName(types, structType, key)

        if (!isNestedValue(value)) {
          return (
            <div key={key} className="message">
              <div className="key">{label}</div>
              <TypedDataFieldValue value={value} />
            </div>
          )
        }

        const childSummary = Array.isArray(value)
          ? t("signing.entryCount", { count: value.length })
          : childType

        return (
          <details key={key} open>
            <summary>
              <span className="toggle" />
              <span className="key">{label}</span>
              {childSummary !== undefined && (
                <span className="child_summary">{childSummary}</span>
              )}
            </summary>
            <div className="children">
              <TypedDataFields
                fields={value}
                structType={childType}
                types={types}
              />
            </div>
          </details>
        )
      })}
      <style jsx>
        {`
          .message {
            display: flex;
            justify-content: space-between;
            padding-top: 8px;
            min-width: 0;
          }
          .key {
            color: var(--green-40);
            flex-shrink: 0;
          }
          details {
            padding-top: 8px;
          }
          summary {
            display: flex;
            align-items: center;
            cursor: pointer;
            list-style: none;
          }
          summary::-webkit-details-marker {
            display: none;
          }
          .toggle {
            position: relative;
            width: 12px;
            height: 12px;
            margin-right: 6px;
            flex-shrink: 0;
          }
          .toggle::before,
          .toggle::after {
            content: "";
            position: absolute;
            top: 5px;
            left: 0;
            width: 12px;
            height: 2px;
            border-radius: 1px;
            background-color: var(--green-40);
            transition: transform 200ms ease-out;
          }
          /* The second bar is upright in the plus and rotates flat onto the
             first when the field opens, leaving a minus. */
          .toggle::after {
            transform: rotate(90deg);
          }
          details[open] > summary > .toggle::after {
            transform: rotate(180deg);
          }
          @media (prefers-reduced-motion: reduce) {
            .toggle::after {
              transition: none;
            }
          }
          .child_summary {
            margin-left: auto;
            color: var(--green-60);
            font-size: 14px;
          }
          .children {
            margin: 0 0 0 5px;
            padding-left: 12px;
            border-left: 1px solid var(--green-80);
          }
          .empty {
            padding-top: 8px;
            color: var(--green-60);
          }
        `}
      </style>
    </>
  )
}

type BasicTypedDataDetailsProps<
  T extends Record<string, unknown> = Record<string, unknown>,
> = {
  primaryType: string
  fieldsToDisplay: T
  types?: TypedDataTypes
}

function BasicTypedDataDetails<
  T extends Record<string, unknown> = Record<string, unknown>,
>({
  primaryType,
  fieldsToDisplay,
  types,
}: BasicTypedDataDetailsProps<T>): ReactElement {
  const { t } = useTranslation()

  return (
    <div className="messages">
      <div className="message">
        <div className="key">{t("signing.type")}</div>
        <TypedDataFieldValue value={primaryType} />
      </div>
      <TypedDataFields
        fields={fieldsToDisplay}
        structType={types === undefined ? undefined : primaryType}
        types={types}
      />
      <style jsx>
        {`
          .messages {
            display: flex;
            flex-flow: column;
            font-weight: 500;
            width: 100%;
            padding: 16px 0 0;
          }
          .message {
            display: flex;
            justify-content: space-between;
            padding-top: 8px;
          }
          .key {
            color: var(--green-40);
          }
        `}
      </style>
    </div>
  )
}

export type TypedDataSignatureDetailsProps = {
  typedDataRequest: EnrichedSignTypedDataRequest
}

export default function TypedDataSignatureDetails({
  typedDataRequest,
}: TypedDataSignatureDetailsProps): ReactElement {
  const { annotation, typedData } = typedDataRequest

  switch (annotation?.type) {
    case "EIP-2612":
      return (
        <DataSignatureDetails requestingSource={capitalize(annotation.source)}>
          <BasicTypedDataDetails
            primaryType={typedData.primaryType}
            fieldsToDisplay={annotation.displayFields}
          />
        </DataSignatureDetails>
      )
    case "safe-transaction": {
      const fields = (
        <BasicTypedDataDetails
          primaryType={typedData.primaryType}
          fieldsToDisplay={typedData.message}
          types={typedData.types}
        />
      )
      const source = typedData.domain.name ?? "Safe"

      if (!hasSafeSimulationDetails(annotation)) {
        return (
          <DataSignatureDetails requestingSource={source}>
            {fields}
          </DataSignatureDetails>
        )
      }

      // Lead with what the transaction does; the raw fields follow in their
      // own card under the Safe's name.
      return (
        <>
          <DataSignatureDetails>
            <SafeTransactionSimulation annotation={annotation} />
          </DataSignatureDetails>
          <DataSignatureDetails requestingSource={source} excludeTitle>
            {fields}
          </DataSignatureDetails>
        </>
      )
    }
    default:
      return (
        <DataSignatureDetails requestingSource={typedData.domain.name}>
          <BasicTypedDataDetails
            primaryType={typedData.primaryType}
            fieldsToDisplay={typedData.message}
            types={typedData.types}
          />
        </DataSignatureDetails>
      )
  }
}
