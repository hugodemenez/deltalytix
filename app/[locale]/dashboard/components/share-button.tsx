"use client"

import { useState, useMemo, useEffect, useCallback, useRef, forwardRef } from "react"
import { Button } from "@/components/ui/button"
import { Share, Share2, Check, ChevronsUpDown, Copy, Layout, ExternalLink, Download } from "lucide-react"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { useI18n, useCurrentLocale } from "@/locales/client"
import { addDays, startOfDay, endOfDay, format } from "date-fns"
import { createShared } from "@/server/shared"
import { toast } from "sonner"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { ScrollArea } from "@/components/ui/scroll-area"
import { DateRange } from "react-day-picker"
import { Calendar } from "@/components/ui/calendar"
import { Input } from "@/components/ui/input"
import { SharedLayoutsManager } from "./shared-layouts-manager"
import confetti from 'canvas-confetti'
import { fr } from 'date-fns/locale'
import { useTradesStore } from "../../../../store/trades-store"
import { useUserStore } from "../../../../store/user-store"
import { useData } from "@/context/data-provider"
import { useBreakevenStore } from "@/store/widgets/breakeven-store"
import { useTradeGroupingStore } from "@/store/widgets/trade-grouping-store"

interface ShareButtonProps {
  variant?: "ghost" | "outline" | "secondary"
  size?: "default" | "sm" | "lg" | "icon"
  currentLayout?: {
    desktop: any[]
    mobile: any[]
  }
  compact?: boolean
  appearance?: "toolbar" | "navbar"
}

const PICKER_START_MONTH = new Date(2000, 0)
const PICKER_END_MONTH = new Date(new Date().getFullYear() + 2, 11)

function ShareDatePickerCalendar({
  selected,
  onSelect,
  month,
  onMonthChange,
  locale,
  disabled,
}: {
  selected?: Date
  onSelect: (date: Date | undefined) => void
  month?: Date
  onMonthChange: (month: Date) => void
  locale?: typeof fr
  disabled?: (date: Date) => boolean
}) {
  return (
    <Calendar
      mode="single"
      captionLayout="dropdown"
      startMonth={PICKER_START_MONTH}
      endMonth={PICKER_END_MONTH}
      month={month}
      onMonthChange={onMonthChange}
      selected={selected}
      onSelect={onSelect}
      locale={locale}
      disabled={disabled}
      autoFocus
    />
  )
}

function triggerConfetti() {
  const count = 200
  const defaults = {
    origin: { y: 0.7 },
    zIndex: 9999,
  }

  function fire(particleRatio: number, opts: confetti.Options) {
    confetti({
      ...defaults,
      ...opts,
      particleCount: Math.floor(count * particleRatio),
    })
  }

  fire(0.25, {
    spread: 26,
    startVelocity: 55,
  })

  fire(0.2, {
    spread: 60,
  })

  fire(0.35, {
    spread: 100,
    decay: 0.91,
    scalar: 0.8,
  })

  fire(0.1, {
    spread: 120,
    startVelocity: 25,
    decay: 0.92,
    scalar: 1.2,
  })

  fire(0.1, {
    spread: 120,
    startVelocity: 45,
  })
}

export const ShareButton = forwardRef<HTMLButtonElement, ShareButtonProps>(
  ({ variant = "ghost", size = "icon", currentLayout, appearance = "toolbar" }, ref) => {
    const t = useI18n()
    const locale = useCurrentLocale()
    const dateLocale = locale === 'fr' ? fr : undefined
    const user = useUserStore(state => state.user)
    const timezone = useUserStore(state => state.timezone)
    const trades = useTradesStore(state => state.trades)
    // The PDF charts are snapshots of the live dashboard widgets, which render
    // from the data provider's globally-filtered `formattedTrades`. Use the same
    // source for the summary so the numbers always match the charts.
    const { formattedTrades, dateRange: globalDateRange, accountNumbers: globalAccountNumbers } = useData()
    const breakevenRange = useBreakevenStore((state) => state.range)
  const tradeGrouping = useTradeGroupingStore((state) => state.config)
    const [selectedAccounts, setSelectedAccounts] = useState<string[]>([])
    const [open, setOpen] = useState(false)
    const [comboboxOpen, setComboboxOpen] = useState(false)
    const [searchQuery, setSearchQuery] = useState("")
    const [shareUrl, setShareUrl] = useState<string>("")
    const [showManager, setShowManager] = useState(false)
    const [shareTitle, setShareTitle] = useState("")
    const [isExporting, setIsExporting] = useState(false)
    const [isSharing, setIsSharing] = useState(false)
    const hasInitializedAccounts = useRef(false)

    // Get the earliest and latest trade dates
    const defaultDateRange = useMemo(() => {
      if (!trades || trades.length === 0 || !Array.isArray(trades)) {
        return {
          from: new Date(),
          to: undefined
        }
      }

      const timestamps = trades.map(trade => new Date(trade.entryDate).getTime())
      return {
        from: startOfDay(new Date(Math.min(...timestamps))),
        to: undefined
      }
    }, [trades])

    const [selectedDateRange, setSelectedDateRange] = useState<DateRange>({
      from: defaultDateRange.from,
      to: undefined
    } as DateRange)
    const [dateAccordion, setDateAccordion] = useState<string>("")
    const [fromCalendarMonth, setFromCalendarMonth] = useState<Date>(
      defaultDateRange.from ?? new Date()
    )
    const [toCalendarMonth, setToCalendarMonth] = useState<Date>(
      defaultDateRange.from ?? new Date()
    )

    const formatShareDate = (date: Date) =>
      format(date, "LLL dd, y", { locale: dateLocale })

    // Update date range when trades change
    useEffect(() => {
      setSelectedDateRange({
        from: defaultDateRange.from,
        to: undefined
      })
      setFromCalendarMonth(defaultDateRange.from ?? new Date())
      setToCalendarMonth(defaultDateRange.from ?? new Date())
    }, [defaultDateRange])

    // Get unique account numbers from trades
    const accountNumbers = useMemo(() => {
      if (!trades || !Array.isArray(trades)) return []
      return Array.from(new Set(trades.map(trade => trade.accountNumber)))
    }, [trades])

    const filteredAccounts = useMemo(() => {
      if (!searchQuery) return accountNumbers
      return accountNumbers.filter(account => 
        account.toLowerCase().includes(searchQuery.toLowerCase())
      )
    }, [accountNumbers, searchQuery])

    const isSharingAllAccounts = useMemo(
      () =>
        accountNumbers.length > 0 &&
        accountNumbers.every((account) => selectedAccounts.includes(account)),
      [accountNumbers, selectedAccounts]
    )

    useEffect(() => {
      if (!open || hasInitializedAccounts.current || accountNumbers.length === 0) {
        return
      }
      setSelectedAccounts(accountNumbers)
      hasInitializedAccounts.current = true
    }, [open, accountNumbers])

    const accountPickerLabel = isSharingAllAccounts
      ? t("share.allAccounts")
      : selectedAccounts.length === 0
        ? t("share.accountsPlaceholder")
        : `${selectedAccounts.length} / ${accountNumbers.length} ${t("share.accounts")}`

    const getFilteredTrades = useCallback(() => {
      if (!selectedDateRange.from) {
        return []
      }

      const fromDate = startOfDay(selectedDateRange.from)
      const toDate = selectedDateRange.to ? endOfDay(selectedDateRange.to) : undefined

      return trades.filter((trade) => {
        const tradeDate = new Date(trade.entryDate)
        const hasValidDate = !Number.isNaN(tradeDate.getTime())
        if (!hasValidDate) {
          return false
        }

        return (isSharingAllAccounts || selectedAccounts.includes(trade.accountNumber)) &&
          tradeDate >= fromDate &&
          (!toDate || tradeDate <= toDate)
      })
    }, [selectedDateRange.from, selectedDateRange.to, isSharingAllAccounts, selectedAccounts, trades])

    const showExportError = useCallback((description: string) => {
      toast.error(t("share.exportPdfErrorTitle"), {
        description,
      })
    }, [t])

    const handleShare = async () => {
      if (isSharing) {
        return
      }
      try {
        if (!user) {
          toast.error(t('share.error'), {
            description: t('share.error.auth'),
          })
          return
        }

        if (selectedAccounts.length === 0) {
          toast.error(t('share.error'), {
            description: t('share.error.noAccount'),
          })
          return
        }

        if (!selectedDateRange.from) {
          toast.error(t('share.error'), {
            description: t('share.error.noStartDate'),
          })
          return
        }

        const filteredTrades = getFilteredTrades()

        const fromDate = startOfDay(selectedDateRange.from)
        const toDate = selectedDateRange.to ? endOfDay(selectedDateRange.to) : undefined

        if (filteredTrades.length === 0) {
          toast.error(t('share.error'), {
            description: t('share.error.noTrades'),
          })
          return
        }

        setIsSharing(true)

        const slug = await createShared({
          userId: user.id,
          title: shareTitle.trim() || t("share.defaultTitle"),
          description: `Trades from ${selectedDateRange.from.toLocaleDateString()}${selectedDateRange.to ? ` to ${selectedDateRange.to.toLocaleDateString()}` : ''}`,
          isPublic: true,
          accountNumbers: isSharingAllAccounts ? [] : selectedAccounts,
          dateRange: {
            from: fromDate,
            ...(toDate && { to: toDate })
          },
          expiresAt: addDays(new Date(), 7),
          desktop: currentLayout?.desktop || [
            {
              i: "widget1732477563848",
              type: "calendarWidget",
              size: "large",
              x: 0,
              y: 1,
              w: 6,
              h: 8
            },
            {
              i: "widget1732477566865",
              type: "equityChart",
              size: "medium",
              x: 6,
              y: 1,
              w: 6,
              h: 4
            },
            {
              i: "widget1734881236127",
              type: "pnlChart",
              size: "medium",
              x: 6,
              y: 5,
              w: 6,
              h: 4
            },
            {
              i: "widget1734881247979",
              type: "cumulativePnl",
              size: "tiny",
              x: 0,
              y: 0,
              w: 3,
              h: 1
            },
            {
              i: "widget1734881251266",
              type: "longShortPerformance",
              size: "tiny",
              x: 3,
              y: 0,
              w: 3,
              h: 1
            },
            {
              i: "widget1734881254352",
              type: "tradePerformance",
              size: "tiny",
              x: 6,
              y: 0,
              w: 3,
              h: 1
            },
            {
              i: "widget1734881263452",
              type: "averagePositionTime",
              size: "tiny",
              x: 9,
              y: 0,
              w: 3,
              h: 1
            }
          ],
          mobile: currentLayout?.mobile || [
            {
              i: "widget1732477563848",
              type: "calendarWidget",
              size: "large",
              x: 0,
              y: 2,
              w: 12,
              h: 6
            },
            {
              i: "widget1732477566865",
              type: "equityChart",
              size: "medium",
              x: 0,
              y: 8,
              w: 12,
              h: 6
            },
            {
              i: "widget1734881247979",
              type: "cumulativePnl",
              size: "tiny",
              x: 0,
              y: 0,
              w: 12,
              h: 1
            },
            {
              i: "widget1734881254352",
              type: "tradePerformance",
              size: "tiny",
              x: 0,
              y: 1,
              w: 12,
              h: 1
            }
          ]
        })

        // Set the share URL
        const url = `${window.location.origin}/shared/${slug}`
        setShareUrl(url)

        toast.success(t('share.shareSuccess'), {
          description: t('share.shareSuccessDescription'),
        })

        // Trigger confetti animation
        setTimeout(() => {
          triggerConfetti()
        }, 1000)
      } catch (error) {
        console.error('Error sharing trades:', error)
        toast.error(t('share.error'), {
          description: error instanceof Error ? error.message : t('share.error.description'),
        })
      } finally {
        setIsSharing(false)
      }
    }

    const handleExportPdf = async () => {
      if (isExporting) {
        return
      }
      try {
        // The PDF mirrors the current dashboard, so it uses the same globally
        // filtered trades the widgets render from.
        const filteredTrades = formattedTrades

        if (filteredTrades.length === 0) {
          showExportError(t("share.error.noTrades"))
          return
        }

        setIsExporting(true)

        // Generate the PDF on the server. Rendering it in the browser
        // (html2canvas + jsPDF) exhausted mobile tab memory and triggered tab
        // reloads; here we only POST the trades already in memory and download
        // the finished file the server returns.
        const payload = {
          locale,
          timezone,
          title: shareTitle.trim() || t("share.defaultTitle"),
          dateRange: globalDateRange?.from
            ? {
                from: globalDateRange.from.toISOString(),
                to: globalDateRange.to ? globalDateRange.to.toISOString() : null,
              }
            : null,
          accountNumbers: globalAccountNumbers,
          breakevenRange,
          tradeGrouping,
          trades: filteredTrades.map((trade) => ({
            entryDate: trade.entryDate,
            closeDate: trade.closeDate ?? null,
            pnl: Number(trade.pnl || 0),
            commission: Number(trade.commission || 0),
            accountNumber: trade.accountNumber,
            side: trade.side ?? null,
            quantity: Number(trade.quantity || 0),
            instrument: trade.instrument,
            timeInPosition: Number(trade.timeInPosition || 0),
            entryId: trade.entryId ?? null,
            closeId: trade.closeId ?? null,
            groupId: trade.groupId ?? null,
          })),
        }

        const response = await fetch("/api/dashboard-pdf", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        })

        if (!response.ok) {
          throw new Error(`PDF request failed with status ${response.status}`)
        }

        const blob = await response.blob()
        const url = URL.createObjectURL(blob)
        const link = document.createElement("a")
        link.href = url
        link.download = `dashboard-statement-${format(new Date(), "yyyy-MM-dd")}.pdf`
        document.body.appendChild(link)
        link.click()
        link.remove()
        URL.revokeObjectURL(url)

        toast.success(t("share.exportPdfSuccess"), {
          description: t("share.exportPdfSuccessDescription"),
        })
      } catch (error) {
        console.error("Error exporting dashboard PDF:", error)
        showExportError(t("share.exportPdfError"))
      } finally {
        setIsExporting(false)
      }
    }

    const handleCopyUrl = async () => {
      try {
        await navigator.clipboard.writeText(shareUrl)
        toast.success(t('share.urlCopied'))
      } catch (error) {
        console.error('Error copying URL:', error)
      }
    }

    const toggleAccount = (account: string) => {
      setSelectedAccounts(prev => 
        prev.includes(account) 
          ? prev.filter(a => a !== account)
          : [...prev, account]
      )
    }

    const selectAll = () => {
      setSelectedAccounts(accountNumbers)
    }

    const deselectAll = () => {
      setSelectedAccounts([])
    }

    return (
      <Dialog open={open} onOpenChange={(isOpen) => {
        setOpen(isOpen)
        if (isOpen) {
          setShareTitle(t("share.defaultTitle"))
          setSelectedAccounts(accountNumbers)
          hasInitializedAccounts.current = accountNumbers.length > 0
        } else {
          setShowManager(false)
          setShareUrl("")
          setShareTitle("")
          setSelectedAccounts([])
          setDateAccordion("")
          hasInitializedAccounts.current = false
        }
      }}>
        <DialogTrigger asChild>
          {appearance === "navbar" ? (
            <button
              ref={ref}
              type="button"
              aria-label={t("share.button")}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] text-[#171717] transition-colors hover:bg-[#FAFAFA] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 dark:text-foreground dark:hover:bg-muted/40"
            >
              <Share2 className="h-4 w-4" strokeWidth={1.75} />
            </button>
          ) : (
            <Button
              ref={ref}
              variant={variant}
              size={size}
              aria-label={t("share.button")}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full p-0 transition-transform active:scale-95 md:h-10 md:w-auto md:min-w-[120px] md:gap-3 md:px-4"
            >
              <Share className="h-4 w-4 shrink-0" />
              <span className="hidden text-sm font-medium md:inline">
                {t("share.button")}
              </span>
            </Button>
          )}
        </DialogTrigger>
        <DialogContent
          className="sm:max-w-4xl h-[90vh] sm:h-[85vh] w-[95vw]"
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <div className="h-full flex flex-col overflow-y-hidden">
              <DialogHeader>
                <DialogTitle>{t("share.title")}</DialogTitle>
                <DialogDescription className="sr-only">
                  {t("share.description")}
                </DialogDescription>
              </DialogHeader>
            <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6">
              <div className="h-full">
                {showManager ? (
                  <SharedLayoutsManager onBack={() => setShowManager(false)} />
                ) : shareUrl ? (
                  <div className="h-full flex items-center justify-center">
                    <div className="w-full max-w-xl space-y-6 -mt-20">
                      <div className="text-center space-y-2">
                        <h3 className="text-lg font-semibold">{t("share.shareSuccess")}</h3>
                        <p className="text-muted-foreground">{t("share.shareSuccessDescription")}</p>
                      </div>
                      <div className="space-y-2">
                        <Label className="text-center block">{t("share.shareUrl")}</Label>
                        <div className="relative">
                          <Input
                            readOnly
                            value={shareUrl}
                            className="pr-24 font-mono text-base sm:text-sm bg-muted text-center"
                          />
                          <div className="absolute right-0 top-0 h-full flex items-center gap-1 pr-2">
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={handleCopyUrl}
                              className="h-7 w-7"
                            >
                              <Copy className="h-4 w-4" />
                              <span className="sr-only">{t("share.copyUrl")}</span>
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => window.open(shareUrl, '_blank')}
                              className="h-7 w-7"
                            >
                              <ExternalLink className="h-4 w-4" />
                              <span className="sr-only">{t("share.openInNewTab")}</span>
                            </Button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="max-w-7xl mx-auto space-y-4">
                    <div className="space-y-2">
                      <Label>{t("share.titleLabel")}</Label>
                      <Input
                        placeholder={t("share.titlePlaceholder")}
                        value={shareTitle}
                        onChange={(e) => setShareTitle(e.target.value)}
                        autoFocus={false}
                        className="text-base sm:text-sm"
                      />
                    </div>
                    <div className="space-y-2 relative">
                      <Label htmlFor="share-accounts-picker">{t("share.accountsLabel")}</Label>
                      <Popover open={comboboxOpen} onOpenChange={setComboboxOpen} modal>
                        <PopoverTrigger asChild>
                          <Button
                            id="share-accounts-picker"
                            variant="outline"
                            role="combobox"
                            aria-expanded={comboboxOpen}
                            className="w-full justify-between"
                          >
                            <span className={selectedAccounts.length === 0 ? "text-muted-foreground" : undefined}>
                              {accountPickerLabel}
                            </span>
                            <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent 
                          className="w-(--radix-popover-trigger-width) p-0" 
                          align="start" 
                          side="bottom" 
                          sideOffset={4}
                          style={{ zIndex: 99999 }}
                        >
                          <Command shouldFilter={false}>
                            <CommandInput 
                              placeholder={t("share.searchAccounts")} 
                              value={searchQuery}
                              onValueChange={setSearchQuery}
                            />
                            <CommandEmpty>{t("share.noAccountFound")}</CommandEmpty>
                            <CommandList>
                              <CommandGroup>
                                <CommandItem
                                  value="select-all"
                                  onSelect={() => {
                                    if (isSharingAllAccounts) {
                                      deselectAll()
                                    } else {
                                      selectAll()
                                    }
                                  }}
                                  className="flex items-center gap-2"
                                >
                                  <Check
                                    className="h-4 w-4 opacity-0 data-[selected=true]:opacity-100"
                                    data-selected={isSharingAllAccounts}
                                  />
                                  <span className="flex-1">{t("filters.selectAllAccounts")}</span>
                                </CommandItem>
                                <ScrollArea className="h-48">
                                  {filteredAccounts.map((account) => (
                                    <CommandItem
                                      key={account}
                                      value={account}
                                      onSelect={() => toggleAccount(account)}
                                      className="flex items-center gap-2 cursor-pointer"
                                    >
                                      <Check
                                        className="h-4 w-4 opacity-0 data-[selected=true]:opacity-100"
                                        data-selected={selectedAccounts.includes(account)}
                                      />
                                      <span className="flex-1">{account}</span>
                                    </CommandItem>
                                  ))}
                                </ScrollArea>
                              </CommandGroup>
                            </CommandList>
                          </Command>
                        </PopoverContent>
                      </Popover>
                    </div>
                    <Accordion
                      type="single"
                      collapsible
                      value={dateAccordion || undefined}
                      onValueChange={(value) => {
                        setDateAccordion(value)
                        if (value === "start") {
                          setFromCalendarMonth(selectedDateRange.from ?? new Date())
                        }
                        if (value === "end") {
                          setToCalendarMonth(
                            selectedDateRange.to ?? selectedDateRange.from ?? new Date()
                          )
                        }
                      }}
                      className="rounded-lg border bg-card"
                    >
                      <AccordionItem value="start" className="px-3">
                        <AccordionTrigger className="gap-2 py-3 hover:no-underline">
                          <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-start">
                            <span className="font-medium text-wrap">
                              {t("share.startDateLabel")}
                            </span>
                            <span className="text-sm font-normal text-wrap tabular-nums text-muted-foreground">
                              {selectedDateRange.from
                                ? formatShareDate(selectedDateRange.from)
                                : t("share.startDatePlaceholder")}
                            </span>
                          </span>
                        </AccordionTrigger>
                        <AccordionContent className="p-0">
                          <div className="flex justify-center border-t border-border/60 bg-popover px-1 py-2">
                            <ShareDatePickerCalendar
                              selected={selectedDateRange.from}
                              month={fromCalendarMonth}
                              onMonthChange={setFromCalendarMonth}
                              locale={dateLocale}
                              onSelect={(date) => {
                                setSelectedDateRange((prev) => ({
                                  ...prev,
                                  from: date || prev.from,
                                }))
                                if (date) {
                                  setFromCalendarMonth(date)
                                  setDateAccordion("")
                                }
                              }}
                            />
                          </div>
                        </AccordionContent>
                      </AccordionItem>
                      <AccordionItem value="end" className="border-b-0 px-3">
                        <AccordionTrigger className="gap-2 py-3 hover:no-underline">
                          <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-start">
                            <span className="font-medium text-wrap">
                              {t("share.endDateLabel")}
                            </span>
                            <span className="text-sm font-normal text-wrap tabular-nums text-muted-foreground">
                              {selectedDateRange.to
                                ? formatShareDate(selectedDateRange.to)
                                : t("share.endDatePlaceholder")}
                            </span>
                          </span>
                        </AccordionTrigger>
                        <AccordionContent className="p-0">
                          <div className="flex justify-center border-t border-border/60 bg-popover px-1 py-2">
                            <ShareDatePickerCalendar
                              selected={selectedDateRange.to}
                              month={toCalendarMonth}
                              onMonthChange={setToCalendarMonth}
                              locale={dateLocale}
                              disabled={(date) =>
                                selectedDateRange.from
                                  ? date < startOfDay(selectedDateRange.from)
                                  : false
                              }
                              onSelect={(date) => {
                                setSelectedDateRange((prev) => ({
                                  ...prev,
                                  to: date,
                                }))
                                if (date) {
                                  setToCalendarMonth(date)
                                  setDateAccordion("")
                                }
                              }}
                            />
                          </div>
                        </AccordionContent>
                      </AccordionItem>
                    </Accordion>
                  </div>
                )}
              </div>
            </div>
            <div className="shrink-0 px-3 sm:px-6 py-3 sm:py-4 border-t bg-background/95 backdrop-blur-sm supports-backdrop-filter:bg-background/60">
              <DialogFooter>
                {showManager ? null : !shareUrl ? (
                  <div className="flex w-full sm:justify-end">
                    <div
                      role="group"
                      className="flex w-full max-w-full flex-col items-stretch rounded-2xl border border-[#E5E5E5] bg-white px-2 py-[6px] shadow-none sm:w-auto sm:flex-row sm:items-center sm:rounded-full dark:border-border dark:bg-background"
                    >
                      <Button
                        variant="ghost"
                        onClick={handleExportPdf}
                        disabled={isExporting}
                        className="inline-flex h-8 items-center justify-center gap-1.5 rounded-none px-2.5 text-sm font-medium text-[#171717] shadow-none hover:bg-transparent dark:text-foreground"
                      >
                        <Download className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                        {isExporting ? t("share.exportPdfInProgress") : t("share.exportPdfButton")}
                      </Button>
                      <span aria-hidden className="hidden h-4 w-px shrink-0 bg-[#E5E5E5] sm:block dark:bg-border" />
                      <span aria-hidden className="mx-2 h-px bg-[#E5E5E5] sm:hidden dark:bg-border" />
                      <Button
                        variant="ghost"
                        onClick={() => setShowManager(true)}
                        className="inline-flex h-8 items-center justify-center gap-1.5 rounded-none px-2.5 text-sm font-medium text-[#171717] shadow-none hover:bg-transparent dark:text-foreground"
                      >
                        <Layout className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                        {t("share.manageLayouts")}
                      </Button>
                      <span aria-hidden className="hidden h-4 w-px shrink-0 bg-[#E5E5E5] sm:block dark:bg-border" />
                      <span aria-hidden className="mx-2 h-px bg-[#E5E5E5] sm:hidden dark:bg-border" />
                      <Button
                        onClick={handleShare}
                        disabled={isSharing}
                        className="h-8 rounded-full bg-[#171717] px-3.5 text-sm font-medium text-white shadow-none hover:bg-[#171717]/90 dark:bg-foreground dark:text-background dark:hover:bg-foreground/90"
                      >
                        {isSharing ? t("share.shareInProgress") : t("share.shareButton")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button
                    onClick={() => {
                      setShareUrl("")
                      setShareTitle("")
                      setOpen(false)
                    }}
                    className="h-8 rounded-full bg-[#171717] px-3.5 text-sm font-medium text-white shadow-none hover:bg-[#171717]/90 dark:bg-foreground dark:text-background dark:hover:bg-foreground/90"
                  >
                    {t("share.quit")}
                  </Button>
                )}
              </DialogFooter>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    )
  }
)

ShareButton.displayName = "ShareButton" 