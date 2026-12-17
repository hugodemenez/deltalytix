"use client";

import { captureImportStarted, captureImportCompleted, captureImportFailed } from "@/lib/connection-analytics";
import { asFileImportPlatform, type FileImportError, type FileImportStep } from "@/lib/import/file-import-events";
import React, { useState, useRef, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  UploadIcon,
  type UploadIconHandle,
} from "@/components/animated-icons/upload";
import { Trade } from "@/prisma/generated/prisma/browser";
import { saveTradesAction } from "@/server/database";
import ImportTypeSelection, { ImportType } from "./import-type-selection";
import FileUpload from "./file-upload";
import HeaderSelection from "./header-selection";
import AccountSelection from "./account-selection";
import ColumnMapping from "./column-mapping";
import { useI18n } from "@/locales/client";
import { ImportDialogHeader } from "./components/import-dialog-header";
import { ImportDialogFooter } from "./components/import-dialog-footer";
import { platforms } from "./config/platforms";
import { FormatPreview } from "./components/format-preview";
import { cn } from "@/lib/utils";
import { useUserStore } from "@/store/user-store";
import { useTradesStore } from "@/store/trades-store";
import PdfUpload, { type PdfUploadEntry } from "./ibkr-pdf/pdf-upload";
import PdfProcessing from "./ibkr-pdf/pdf-processing";
import AtasFileUpload from "./atas/atas-file-upload";
import { isLocalDashboardAuthBypassEnabled } from "@/lib/local-dashboard-auth";
import { createTradeWithDefaults } from "@/lib/trade-factory";

export type Step =
  | "select-import-type"
  | "upload-file"
  | "select-headers"
  | "map-columns"
  | "select-account"
  | "preview-trades"
  | "complete"
  | "process-file";

function getInitialImport(type?: string): { importType: ImportType; step: Step } {
  if (!type) return { importType: "", step: "select-import-type" };
  const lookup = (type === "csv-ai" ? "" : type);
  const platform = platforms.find((entry) => entry.type === lookup)
    ?? platforms.find((entry) => entry.platformName === type);
  const step = platform?.steps.find(({ id }) => id !== "select-import-type")?.id;
  return { importType: platform?.type ?? "", step: step ?? "upload-file" };
}

export default function ImportButton({
  compact = false,
  open: controlledOpen,
  onOpenChange,
  initialType,
  hideTrigger = false,
  inline = false,
}: {
  compact?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Platform `type` (or `csv-ai` for AI CSV which uses empty type) */
  initialType?: string
  hideTrigger?: boolean
  /** Render the import steps on the page instead of in a dialog */
  inline?: boolean
}) {
  const [internalOpen, setInternalOpen] = useState<boolean>(false);
  const isControlled = controlledOpen !== undefined;
  const isOpen = inline ? true : isControlled ? controlledOpen : internalOpen;
  const setIsOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const value = typeof next === "function" ? next(isOpen) : next;
      if (!isControlled && !inline) setInternalOpen(value);
      onOpenChange?.(value);
    },
    [isControlled, inline, isOpen, onOpenChange]
  );

  const [step, setStep] = useState<Step>(() => getInitialImport(initialType).step);
  const [importType, setImportType] = useState<ImportType>(() => getInitialImport(initialType).importType);
  const [previousOpen, setPreviousOpen] = useState(isOpen);
  const [previousInitialType, setPreviousInitialType] = useState(initialType);

  if (previousOpen !== isOpen || previousInitialType !== initialType) {
    setPreviousOpen(isOpen);
    setPreviousInitialType(initialType);
    if (isOpen && initialType !== undefined) {
      const initial = getInitialImport(initialType);
      setStep(initial.step);
      setImportType(initial.importType);
    }
  }
  const [pdfEntries, setPdfEntries] = useState<PdfUploadEntry[]>([]);
  const pdfReady = pdfEntries.length > 0 && pdfEntries.every(({ text }) => Boolean(text));
  const [rawCsvData, setRawCsvData] = useState<string[][]>([]);
  const [csvData, setCsvData] = useState<string[][]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [mappings, setMappings] = useState<{ [key: string]: string }>({});
  const [accountNumbers, setAccountNumbers] = useState<string[]>([]);
  const [newAccountNumber, setNewAccountNumber] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [processedTrades, setProcessedTrades] = useState<Partial<Trade>[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const uploadIconRef = useRef<UploadIconHandle>(null);
  const [selectedAccountNumbers, setSelectedAccountNumbers] = useState<string[]>([]);
  const user = useUserStore((state) => state.user);
  const supabaseUser = useUserStore((state) => state.supabaseUser);
  const trades = useTradesStore((state) => state.trades);
  const setTradesStore = useTradesStore((state) => state.setTrades);
  const t = useI18n();

  const filePlatform = asFileImportPlatform(importType || "csv-ai");
  const started = useRef(false);
  const reportedMappingFailure = useRef(false);
  const startFileImport = useCallback(() => {
    if (!filePlatform || started.current) return;
    started.current = true;
    captureImportStarted(filePlatform);
  }, [filePlatform]);

  const reportFailure = useCallback((failureStep: FileImportStep, code: FileImportError) => {
    if (filePlatform && started.current) captureImportFailed(filePlatform, failureStep, code);
  }, [filePlatform]);

  const reportPdfParseFailure = useCallback(() => {
    reportFailure("parse", "PARSE_FAILED");
  }, [reportFailure]);

  const setFileError = useCallback((next: string | null | ((prev: string | null) => string | null)) => {
    if (typeof next === "string") {
      const parsing = step === "upload-file";
      reportFailure(parsing ? "parse" : "mapping", parsing ? "PARSE_FAILED" : "MAPPING_FAILED");
    }
    setError(next);
  }, [step, reportFailure]);

  const setFileProcessorTrades = useCallback((result: React.SetStateAction<Partial<Trade>[]>) => {
    if (typeof result === "function") {
      setProcessedTrades(result);
      return;
    }
    if (csvData.length && result.length === 0 && !reportedMappingFailure.current) {
      reportedMappingFailure.current = true;
      reportFailure("mapping", "NO_TRADES");
    } else if (result.length > 0) {
      reportedMappingFailure.current = false;
    }
    setProcessedTrades(result);
  }, [csvData.length, reportFailure]);

  const resetImportState = useCallback(() => {
    started.current = false;
    reportedMappingFailure.current = false;
    setPdfEntries([]);
    setSelectedAccountNumbers([]);
    setImportType("");
    setStep("select-import-type");
    setRawCsvData([]);
    setCsvData([]);
    setHeaders([]);
    setMappings({});
    setAccountNumbers([]);
    setNewAccountNumber("");
    setProcessedTrades([]);
    setError(null);
  }, []);

  const handleSelectType = useCallback((type: React.SetStateAction<ImportType>) => {
    const next = typeof type === "function" ? type(importType) : type;
    const normalized = next === "csv-ai" ? "" : next;
    if (normalized !== importType) {
      resetImportState();
      setImportType(normalized);
    }
  }, [importType, resetImportState]);

  const handleSave = useCallback(async () => {
    const bypassEnabled = isLocalDashboardAuthBypassEnabled();
    if (!bypassEnabled && (!user || !supabaseUser)) {
      reportFailure("save", "USER_NOT_AUTHENTICATED");
      toast.error(t("import.error.auth"), {
        description: t("import.error.authDescription"),
      });
      return;
    }

    setIsSaving(true);
    try {
      // Filter trades for ATAS based on selectedAccountNumbers
      let tradesToSave = processedTrades;
      if (importType === "atas" && selectedAccountNumbers.length > 0) {
        tradesToSave = processedTrades.filter(
          (trade) =>
            trade.accountNumber &&
            selectedAccountNumbers.includes(trade.accountNumber)
        );
      }

      let newTrades: Trade[] = [];
      // If accountNumbers is empty, we should just save processedTrades with the accountNumber from the processedTrades
      if (accountNumbers.length === 0) {
        newTrades = tradesToSave.map((trade) => {
          return createTradeWithDefaults({
            ...trade,
            accountNumber: trade.accountNumber,
          });
        });
      } else {
        for (const accountNumber of accountNumbers) {
          newTrades = [
            ...newTrades,
            ...tradesToSave.map((trade) => {
              return createTradeWithDefaults({
                ...trade,
                accountNumber: accountNumber,
              });
            }),
          ];
        }
      }

      const result = await saveTradesAction(newTrades, { fileImportPlatform: filePlatform });

      if (result.error) {
        const code = result.error === "DATABASE_ERROR" ? "STORAGE_FAILED"
          : result.error === "INVALID_DATA" ? "NO_TRADES" : result.error;
        reportFailure("save", code);
        if (result.error === "DUPLICATE_TRADES") {
          toast.error(t("import.error.duplicateTrades"), {
            description: t("import.error.duplicateTradesDescription"),
          });
        } else if (result.error === "NO_TRADES_ADDED") {
          toast.error(t("import.error.noTradesAdded"), {
            description: t("import.error.noTradesAddedDescription"),
          });
        } else {
          toast.error(t("import.error.failed"), {
            description: t("import.error.failedDescription"),
          });
        }
        return;
      }

      // Merge server-assigned trades (correct IDs/accountIds) — no full history refetch
      const savedTrades = result.trades ?? newTrades;
      const newIds = new Set(savedTrades.map((t) => t.id));
      setTradesStore([
        ...savedTrades,
        ...trades.filter((t) => !newIds.has(t.id)),
      ]);

      if (filePlatform) captureImportCompleted(filePlatform, result.numberOfTradesAdded);
      toast.success(t("import.success"), {
        description: t("import.successDescription", {
          numberOfTradesAdded: result.numberOfTradesAdded,
        }),
      });
      setIsOpen(false);
      resetImportState();
      if (inline) {
        const initial = getInitialImport(initialType);
        setStep(initial.step);
        setImportType(initial.importType);
      }
    } catch {
      reportFailure("save", "STORAGE_FAILED");
      toast.error(t("import.error.failed"), {
        description: t("import.error.failedDescription"),
      });
    } finally {
      setIsSaving(false);
    }
  }, [filePlatform, reportFailure, processedTrades, accountNumbers, selectedAccountNumbers, importType, user, supabaseUser, t, setIsOpen, setTradesStore, trades, inline, initialType, resetImportState]);

  const handleNextStep = useCallback(async () => {
    const platform =
      platforms.find((p) => p.type === importType) ||
      platforms.find((p) => p.platformName === "csv-ai");
    if (!platform) return;

    const currentStepIndex = platform.steps.findIndex((s) => s.id === step);
    if (currentStepIndex === -1) return;

    // Handle PDF upload step
    if (step === "upload-file" && importType === "ibkr-pdf-import") {
      if (!pdfReady) return;
      setProcessedTrades([]);
      setError(null);
      setStep("process-file");
      return;
    }

    // Handle ATAS account selection step - filtering is now done in handleSave
    // No need to filter here since state updates are async and handleSave will filter

    // Handle standard flow
    const nextStep = platform.steps[currentStepIndex + 1];
    if (!nextStep) {
      await handleSave();
      return;
    }

    setStep(nextStep.id);
  }, [step, importType, pdfReady, handleSave]);

  const handleBackStep = () => {
    const platform =
      platforms.find((p) => p.type === importType) ||
      platforms.find((p) => p.platformName === "csv-ai");
    if (!platform) return;

    const currentStepIndex = platform.steps.findIndex((s) => s.id === step);
    if (currentStepIndex <= 0) return;

    const prevStep = platform.steps[currentStepIndex - 1];
    if (!prevStep) return;
    if (inline && prevStep.id === "select-import-type") return;

    setStep(prevStep.id);
  };

  const renderStep = () => {
    const platform =
      platforms.find((p) => p.type === importType) ||
      platforms.find((p) => p.platformName === "csv-ai");
    if (!platform) return null;

    const currentStep = platform.steps.find((s) => s.id === step);
    if (!currentStep) return null;

    const Component = currentStep.component;

    // Handle special cases for components that need specific props
    if (Component === ImportTypeSelection) {
      return (
        <div className="flex flex-col gap-4 h-full">
          <Component
            selectedType={importType}
            setSelectedType={handleSelectType}
            setIsOpen={setIsOpen}
          />
        </div>
      );
    }
    if (Component === PdfUpload) {
      return <Component entries={pdfEntries} setEntries={setPdfEntries} onStart={startFileImport} onParseFailure={reportPdfParseFailure} />;
    }

    if (Component === FileUpload) {
      return (
        <Component
          importType={importType}
          setRawCsvData={setRawCsvData}
          setCsvData={setCsvData}
          setHeaders={setHeaders}
          setStep={setStep}
          setError={setFileError}
          onStart={startFileImport}
        />
      );
    }

    if (Component === AtasFileUpload) {
      return (
        <Component
          importType={importType}
          setRawCsvData={setRawCsvData}
          setCsvData={setCsvData}
          setHeaders={setHeaders}
          setStep={setStep}
          setError={setFileError}
          onStart={startFileImport}
        />
      );
    }

    if (Component === HeaderSelection) {
      return (
        <Component
          rawCsvData={rawCsvData}
          setCsvData={setCsvData}
          setHeaders={setHeaders}
          setError={setFileError}
        />
      );
    }

    if (Component === AccountSelection) {
      return (
        <Component
          accounts={Array.from(
            new Set(trades.map((trade) => trade.accountNumber))
          )}
          accountNumbers={accountNumbers}
          setAccountNumbers={setAccountNumbers}
          newAccountNumber={newAccountNumber}
          setNewAccountNumber={setNewAccountNumber}
        />
      );
    }


    if (Component === ColumnMapping) {
      return (
        <Component
          headers={headers}
          csvData={csvData}
          mappings={mappings}
          setMappings={setMappings}
          error={error}
          importType={importType}
        />
      );
    }

    if (Component === FormatPreview) {
      return (
        <Component
          trades={csvData}
          setProcessedTrades={setProcessedTrades}
          setIsLoading={setIsLoading}
          isLoading={isLoading}
          headers={headers}
          mappings={mappings}
          onFailure={reportFailure}
        />
      );
    }

    if (Component === PdfProcessing) {
      return (
        <Component
          onFailure={reportPdfParseFailure}
          processedTrades={processedTrades}
          setProcessedTrades={setProcessedTrades}
          entries={pdfEntries}
          userId={user?.id || ""}
        />
      );
    }

    // Handle processor components - only if the current step component is the processor
    if (
      platform.processorComponent &&
      Component === platform.processorComponent
    ) {
      return (
        <platform.processorComponent
          csvData={csvData}
          headers={headers}
          processedTrades={processedTrades}
          setProcessedTrades={setFileProcessorTrades}
          accountNumbers={accountNumbers}
          selectedAccountNumbers={selectedAccountNumbers}
          setSelectedAccountNumbers={setSelectedAccountNumbers}
        />
      );
    }

    // Handle custom components
    if (platform.customComponent) {
      return <platform.customComponent setIsOpen={setIsOpen} />;
    }

    return null;
  };

  const isNextDisabled = () => {
    if (isLoading) return true;

    const platform =
      platforms.find((p) => p.type === importType) ||
      platforms.find((p) => p.platformName === "csv-ai");
    if (!platform) return true;

    const currentStep = platform.steps.find((s) => s.id === step);
    if (!currentStep) return true;

    // File upload step
    if (currentStep.component === FileUpload && csvData.length === 0)
      return true;

    // PDF upload step
    if (currentStep.component === PdfUpload && !pdfReady) return true;
    if (currentStep.component === PdfProcessing && processedTrades.length === 0) return true;

    // Account selection for Tradovate
    if (
      currentStep.component === AccountSelection &&
      importType === "tradovate" &&
      accountNumbers.length === 0 &&
      !newAccountNumber
    )
      return true;

    // Account selection for other platforms
    if (
      currentStep.component === AccountSelection &&
      accountNumbers.length === 0 &&
      !newAccountNumber
    )
      return true;

    // Account selection for ATAS (now handled in processor)
    if (
      importType === "atas" &&
      currentStep.component === platform.processorComponent &&
      selectedAccountNumbers.length === 0
    )
      return true;

    if (
      currentStep.component === FormatPreview &&
      processedTrades.filter((trade) => trade.entryDate).length === 0
    )
      return true;

    return false;
  };

  const platformForNav =
    platforms.find((p) => p.type === importType) ||
    platforms.find((p) => p.platformName === "csv-ai");
  const currentStepIndex =
    platformForNav?.steps.findIndex((s) => s.id === step) ?? -1;
  const previousStep =
    currentStepIndex > 0 ? platformForNav?.steps[currentStepIndex - 1] : null;
  const canGoBack = Boolean(
    previousStep && !(inline && previousStep.id === "select-import-type")
  );

  const flowContent = (
    <>
      <ImportDialogHeader step={step} importType={importType} inline={inline} />

      <div
        className={cn(
          "min-h-0 flex-1 overflow-hidden p-3 sm:p-6",
          inline && "overflow-y-auto p-0 sm:p-0"
        )}
      >
        {renderStep()}
      </div>

      <ImportDialogFooter
        step={step}
        importType={importType}
        onBack={handleBackStep}
        onNext={handleNextStep}
        isSaving={isSaving}
        isNextDisabled={isNextDisabled()}
        canGoBack={canGoBack}
        inline={inline}
      />
    </>
  );

  if (inline) {
    return (
      <div className="flex flex-col gap-6 border-t border-black/10 pt-8 dark:border-white/10">
        {flowContent}
      </div>
    );
  }

  return (
    <div>
      {!hideTrigger && (
        <Button
          onClick={() => setIsOpen(true)}
          variant="default"
          className={cn(
            "justify-center font-normal shrink-0",
            compact
              ? "h-9 w-9 p-0 rounded-md md:justify-start md:text-left md:w-auto md:h-10 md:px-4 md:py-2"
              : "justify-start text-left w-full h-10 px-4 py-2"
          )}
          id="import-data"
          aria-label={t("import.button")}
          onMouseEnter={() => uploadIconRef.current?.startAnimation()}
          onMouseLeave={() => uploadIconRef.current?.stopAnimation()}
        >
          <UploadIcon ref={uploadIconRef} className={cn("h-4 w-4", compact ? "md:mr-2" : "mr-2")} />
          <span className={compact ? "hidden md:inline" : "inline"}>{t("import.button")}</span>
        </Button>
      )}

      <Dialog
        open={isOpen}
        onOpenChange={(open) => {
          setIsOpen(open);
          if (!open) resetImportState();
        }}
      >
        <DialogContent
          className="flex flex-col w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] sm:max-w-[90vw] lg:max-w-[80vw] h-[calc(100dvh-1rem)] sm:h-[85vh] lg:h-[80vh] p-0 gap-0"
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          {flowContent}
        </DialogContent>
      </Dialog>
    </div>
  );
}
