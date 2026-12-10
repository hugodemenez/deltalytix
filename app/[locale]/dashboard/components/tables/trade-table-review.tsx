import React, { useState, useMemo } from "react";
import { useData } from "@/context/data-provider";
import {
  ColumnDef,
  flexRender,
  getCoreRowModel,
  useReactTable,
  getPaginationRowModel,
  SortingState,
  getSortedRowModel,
  ColumnFiltersState,
  getFilteredRowModel,
  sortingFns,
  VisibilityState,
  getExpandedRowModel,
  ExpandedState,
  OnChangeFn,
  PaginationState,
} from "@tanstack/react-table";
import { Button } from "@/components/ui/button";
import {
  ChevronRight,
  ChevronDown,
  ChevronLeft,
  Info,
  Search,
  Filter,
  X,
  MoreHorizontal,
  Settings,
} from "lucide-react";
import { InfoBubble } from "@/components/ui/info-bubble";
import { Switch } from "@/components/ui/switch";
import { Trade } from "@/prisma/generated/prisma/browser";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn, parsePositionTime } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";
import { useI18n } from "@/locales/client";
import { TradeComment } from "./trade-comment";
import { TradeVideoUrl } from "./trade-video-url";
import { TradeTag } from "./trade-tag";
import { formatInTimeZone } from "date-fns-tz";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { DataTableColumnHeader } from "./column-header";
import { createClient } from "@/lib/supabase";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardFooter,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useUserStore } from "@/store/user-store";
import { useTableConfigStore } from "@/store/widgets/table-config-store";
import { useTickDetailsStore } from "@/store/tick-details-store";
import { TradeImageEditor } from "./trade-image-editor";
import { ColumnConfigDialog } from "@/components/ui/column-config-dialog";
import {
  calculateTicksAndPointsForTrades,
  calculateTicksAndPointsForGroupedTrade,
} from "@/lib/tick-calculations";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Trash } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { EditableTimeCell } from "./editable-time-cell";
import { EditableInstrumentCell } from "./editable-instrument-cell";
import { BulkEditPanel } from "./bulk-edit-panel";
import { BulkTagActions } from "./bulk-tag-actions";
import { TradeTableVirtualBody } from "./trade-table-virtual-body";
import { unionTagLists } from "@/lib/trades/tag-merge";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  DEFAULT_TRADE_TABLE_PAGE_SIZE,
  sanitizeTablePageSize,
} from "@/store/widgets/table-config-store";

// Custom Tags Header Component
function TagsColumnHeader() {
  const t = useI18n();
  const { tagFilter, setTagFilter } = useData();
  const tags = useUserStore((state) => state.tags);
  const [searchQuery, setSearchQuery] = useState("");
  const [isOpen, setIsOpen] = useState(false);

  const filteredTags = useMemo(() => {
    return (
      tags?.filter((tag) =>
        tag.name.toLowerCase().includes(searchQuery.toLowerCase()),
      ) ?? []
    );
  }, [tags, searchQuery]);

  const hasActiveFilter = tagFilter.tags.length > 0;

  const handleClearFilter = (e: React.MouseEvent) => {
    e.stopPropagation();
    setTagFilter({ tags: [] });
  };

  return (
    <DropdownMenu open={isOpen} onOpenChange={setIsOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={cn(
            "-ml-3 h-8 data-[state=open]:bg-accent",
            hasActiveFilter && "bg-accent",
          )}
        >
          <span>{t("trade-table.tags")}</span>
          {hasActiveFilter && (
            <Filter className="ml-1 h-3.5 w-3.5 text-muted-foreground/70" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Filter className="mr-2 h-3.5 w-3.5 text-muted-foreground/70" />
            {t("table.filter")}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-80">
            <div className="grid gap-4 p-2">
              <div className="space-y-2">
                <h4 className="font-medium leading-none">
                  {t("trade-table.tags")}
                </h4>
                <p className="text-sm text-muted-foreground">
                  {t("widgets.tags.searchPlaceholder")}
                </p>
              </div>

              {/* Search input */}
              <div className="flex items-center gap-2 bg-muted/30 rounded-md px-2">
                <Search className="h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder={t("widgets.tags.searchPlaceholder")}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="flex-1 border-0 bg-transparent focus-visible:ring-0 focus-visible:ring-offset-0 h-8 text-base sm:text-sm"
                />
              </div>

              {/* Tags list */}
              <div className="max-h-60 min-h-[100px]">
                <ScrollArea className="h-full">
                  <div className="space-y-1">
                    {filteredTags.map((tag) => (
                      <div
                        key={tag.id}
                        className="flex items-center justify-between rounded-md hover:bg-muted/50 transition-colors p-1.5"
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <Checkbox
                            checked={tagFilter.tags.includes(tag.name)}
                            onCheckedChange={(checked) => {
                              setTagFilter((prev) => ({
                                tags: checked
                                  ? [...prev.tags, tag.name]
                                  : prev.tags.filter((t) => t !== tag.name),
                              }));
                            }}
                            id={`tag-filter-${tag.id}`}
                            className="h-4 w-4"
                          />
                          <div
                            className="w-3 h-3 rounded-full shrink-0"
                            style={{ backgroundColor: tag.color || "#CBD5E1" }}
                          />
                          <label
                            htmlFor={`tag-filter-${tag.id}`}
                            className="font-medium cursor-pointer truncate flex-1 text-sm"
                          >
                            {tag.name}
                          </label>
                        </div>
                      </div>
                    ))}
                    {filteredTags.length === 0 && (
                      <div className="flex items-center justify-center text-muted-foreground h-[100px] text-sm">
                        {searchQuery
                          ? t("widgets.tags.noResults")
                          : t("widgets.tags.noTags")}
                      </div>
                    )}
                  </div>
                </ScrollArea>
              </div>

              {/* Action buttons */}
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleClearFilter}
                  className="flex-1"
                  disabled={!hasActiveFilter}
                >
                  {t("table.clear")}
                </Button>
                <Button
                  size="sm"
                  onClick={() => setIsOpen(false)}
                  className="flex-1"
                >
                  {t("table.apply")}
                </Button>
              </div>
            </div>
          </DropdownMenuSubContent>
        </DropdownMenuSub>

        {hasActiveFilter && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={handleClearFilter}>
              <X className="mr-2 h-3.5 w-3.5 text-muted-foreground/70" />
              {t("widgets.tags.clearFilter")} ({tagFilter.tags.length})
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface ExtendedTrade extends Trade {
  imageUrl?: string | undefined;
  tags: string[];
  imageBase64: string | null;
  imageBase64Second: string | null;
  comment: string | null;
  videoUrl: string | null;
  trades: ExtendedTrade[];
}

const supabase = createClient();

interface TradeTableReviewConfig {
  style?: {
    height?: string | number;
    width?: string | number;
  };
  columns?: string[]; // Array of column IDs to show
  showHeader?: boolean; // Whether to show the Card header (not the table column headers)
  expandByDefault?: boolean; // Whether to expand all expandable rows by default
  groupTrades?: boolean; // Whether to group trades (default: true)
  disableColumnConfig?: boolean; // Whether to disable column configuration/hiding (default: false)
}

interface TradeTableReviewProps {
  tradesParam?: Trade[];
  config?: TradeTableReviewConfig;
}

function getColumnDefId(columnDef: ColumnDef<ExtendedTrade>): string | undefined {
  if (columnDef.id) return columnDef.id
  if ("accessorKey" in columnDef && typeof columnDef.accessorKey === "string") {
    return columnDef.accessorKey
  }
  return undefined
}

export function TradeTableReview({ tradesParam, config }: TradeTableReviewProps) {
  const t = useI18n();
  const { formattedTrades, updateTrades, deleteTrades } = useData();
  const tags = useUserStore((state) => state.tags);
  const timezone = useUserStore((state) => state.timezone);
  const tickDetails = useTickDetailsStore((state) => state.tickDetails);
  let contextTrades = formattedTrades;

  if (tradesParam) {
    contextTrades = tradesParam;
  }

  // Get table configuration from store
  const {
    tables,
    updateSorting,
    updateColumnFilters,
    updateColumnVisibilityState,
    updatePageSize,
    updateGroupingGranularity,
    updateGroupingMode,
  } = useTableConfigStore();

  const tableConfig = tables["trade-table"];
  const [sorting, setSorting] = useState<SortingState>(
    tableConfig?.sorting || [{ id: "entryDate", desc: true }],
  );
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>(
    tableConfig?.columnFilters || [],
  );
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>(
    tableConfig?.columnVisibility || {},
  );
  const [expanded, setExpanded] = useState<ExpandedState>({});
  const [pageSize, setPageSize] = useState(() =>
    sanitizeTablePageSize(tableConfig?.pageSize),
  );
  const [groupingGranularity, setGroupingGranularity] = useState<number>(
    tableConfig?.groupingGranularity || 0,
  );
  const [groupingMode, setGroupingMode] = useState<
    "time" | "instrument" | "account" | "creationDate"
  >(tableConfig?.groupingMode || "time");
  const [selectedTrades, setSelectedTrades] = useState<string[]>([]);
  const [showPoints, setShowPoints] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const [showBulkEdit, setShowBulkEdit] = useState(false);
  const [hasInitializedExpanded, setHasInitializedExpanded] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);

  // Sync local state with store
  React.useEffect(() => {
    if (tableConfig) {
      setSorting(tableConfig.sorting);
      setColumnFilters(tableConfig.columnFilters);
      // When column config is disabled, force all columns to be visible (empty visibility state)
      if (config?.disableColumnConfig) {
        setColumnVisibility({});
      } else {
        setColumnVisibility(tableConfig.columnVisibility);
      }
      setPageSize(sanitizeTablePageSize(tableConfig.pageSize));
      setGroupingGranularity(tableConfig.groupingGranularity);
      setGroupingMode(tableConfig.groupingMode || "time");
    }
  }, [tableConfig, config?.disableColumnConfig]);

  // Show bulk edit panel when multiple trades are selected
  React.useEffect(() => {
    setShowBulkEdit(selectedTrades.length > 1);
  }, [selectedTrades]);

  // Update store when local state changes
  const handleSortingChange: OnChangeFn<SortingState> = (updaterOrValue) => {
    const newSorting =
      typeof updaterOrValue === "function"
        ? updaterOrValue(sorting)
        : updaterOrValue;
    setSorting(newSorting);
    updateSorting("trade-table", newSorting);
  };

  const handleColumnFiltersChange: OnChangeFn<ColumnFiltersState> = (
    updaterOrValue,
  ) => {
    const newFilters =
      typeof updaterOrValue === "function"
        ? updaterOrValue(columnFilters)
        : updaterOrValue;
    setColumnFilters(newFilters);
    updateColumnFilters("trade-table", newFilters);
  };

  const handleColumnVisibilityChange: OnChangeFn<VisibilityState> = (
    updaterOrValue,
  ) => {
    // Prevent column visibility changes if disabled
    if (config?.disableColumnConfig) {
      return;
    }
    const newVisibility =
      typeof updaterOrValue === "function"
        ? updaterOrValue(columnVisibility)
        : updaterOrValue;
    setColumnVisibility(newVisibility);
    updateColumnVisibilityState("trade-table", newVisibility);
  };

  const handlePageSizeChange = (newPageSize: number) => {
    const safePageSize = sanitizeTablePageSize(newPageSize);
    setPageSize(safePageSize);
    setPageIndex(0); // Reset to first page when page size changes
    updatePageSize("trade-table", safePageSize);
  };

  const handleGroupingGranularityChange = (newGranularity: number) => {
    setGroupingGranularity(newGranularity);
    updateGroupingGranularity("trade-table", newGranularity);
  };

  const handleGroupingModeChange = (
    newMode: "time" | "instrument" | "account" | "creationDate",
  ) => {
    setGroupingMode(newMode);
    updateGroupingMode("trade-table", newMode);
  };

  const handlePaginationChange: OnChangeFn<PaginationState> = (updaterOrValue) => {
    const newPagination =
      typeof updaterOrValue === "function"
        ? updaterOrValue({ pageIndex, pageSize })
        : updaterOrValue;
    setPageIndex(newPagination.pageIndex);
  };

  const trades = contextTrades;

  const handleGroupTrades = async () => {
    if (selectedTrades.length < 2) return;

    // Generate a temporary groupId using timestamp + random number
    const tempGroupId = `temp_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    // Update local state immediately
    await updateTrades(selectedTrades, { groupId: tempGroupId });

    // Reset table selection
    table.resetRowSelection();
    setSelectedTrades([]);
  };

  const handleUngroupTrades = async () => {
    if (selectedTrades.length === 0) return;

    // Update local state immediately
    await updateTrades(selectedTrades, { groupId: null });

    // Reset table selection
    table.resetRowSelection();
    setSelectedTrades([]);
  };

  const handleDeleteTrades = async () => {
    if (selectedTrades.length === 0) return;

    // Filter out empty IDs (group rows have empty IDs)
    const validTradeIds = selectedTrades.filter((id) => id && id !== "");
    if (validTradeIds.length === 0) return;

    // Clear selection immediately for better UX
    setSelectedTrades([]);
    table.resetRowSelection();
    setShowDeleteDialog(false);

    try {
      // deleteTrades optimistically removes trades from local state
      await deleteTrades(validTradeIds);
      toast.success(t("trade-table.deleteSuccess"), {
        description: t("trade-table.deleteSuccessDescription", {
          count: validTradeIds.length,
        }),
      });
    } catch (error) {
      console.error("Error deleting trades:", error);
      toast.error(t("trade-table.deleteError"), {
        description: t("trade-table.deleteErrorDescription"),
      });
    }
  };


  // Group trades by instrument, entry date, and close date with granularity
  // Or return ungrouped trades if groupTrades is false
  const groupedTrades = useMemo(() => {
    // If grouping is disabled, return trades as individual rows
    if (config?.groupTrades === false) {
      return trades.map((trade) => ({
        ...trade,
        trades: [], // Empty trades array means no sub-rows (not expandable)
      })) as ExtendedTrade[];
    }

    // Otherwise, group trades as before
    const groups = new Map<string, ExtendedTrade>();

    trades.forEach((trade) => {
      // Create a key that accounts for granularity
      const entryDate = new Date(trade.entryDate);

      // Round dates based on granularity
      const roundDate = (date: Date) => {
        if (groupingGranularity === 0) return date;
        const roundedDate = new Date(date);
        roundedDate.setSeconds(
          Math.floor(date.getSeconds() / groupingGranularity) *
            groupingGranularity,
        );
        roundedDate.setMilliseconds(0);
        return roundedDate;
      };

      const roundedEntryDate = roundDate(entryDate);

      const autoGroupKey =
        groupingMode === "instrument"
          ? `instrument-${trade.instrument}`
          : groupingMode === "account"
            ? `account-${trade.accountNumber}`
            : groupingMode === "creationDate"
              ? `creationDate-${new Date(trade.createdAt).toDateString()}`
              : `${trade.instrument}-${roundedEntryDate.toISOString()}`;

      const key = trade.groupId ? `${trade.groupId}` : autoGroupKey;

      if (!groups.has(key)) {
        groups.set(key, {
          instrument: trade.instrument,
          entryDate: roundedEntryDate.toISOString(),
          closeDate: trade.closeDate,
          tags: [...trade.tags],
          images: trade.images,
          imageBase64: trade.imageBase64,
          imageBase64Second: trade.imageBase64Second,
          comment: trade.comment,
          videoUrl: null,
          id: "",
          accountNumber: trade.accountNumber,
          accountId: trade.accountId ?? null,
          quantity: trade.quantity,
          entryId: null,
          closeId: null,
          entryPrice: trade.entryPrice,
          closePrice: trade.closePrice,
          pnl: trade.pnl,
          timeInPosition: trade.timeInPosition,
          userId: "",
          side: trade.side,
          commission: trade.commission,
          feeBreakdown: trade.feeBreakdown ?? null,
          trades: [
            {
              ...trade,
              accountId: trade.accountId ?? null,
              trades: [],
            },
          ],
          createdAt: new Date(),
          groupId: trade.groupId || null,
        });
      } else {
        const group = groups.get(key)!;
        group.trades.push({
          ...trade,
          trades: [],
        });
        group.tags = unionTagLists(group.trades.map((groupedTrade) => groupedTrade.tags));
        group.pnl += trade.pnl || 0;
        group.commission += trade.commission || 0;
        group.quantity += trade.quantity || 0;
        // Update closeDate to the latest one
        if (new Date(trade.closeDate) > new Date(group.closeDate)) {
          group.closeDate = trade.closeDate;
        }
        // Update timeInPosition to the longest one
        if ((trade.timeInPosition || 0) > (group.timeInPosition || 0)) {
          group.timeInPosition = trade.timeInPosition;
        }
        if (!group.accountNumber.includes(trade.accountNumber)) {
          group.accountNumber += ":" + trade.accountNumber;
        }
      }
    });

    return Array.from(groups.values());
  }, [trades, groupingGranularity, groupingMode, config?.groupTrades]);

  // Initialize expanded state when expandByDefault is enabled
  React.useEffect(() => {
    if (config?.expandByDefault && groupedTrades.length > 0 && !hasInitializedExpanded) {
      const initialExpanded: ExpandedState = {};
      groupedTrades.forEach((trade, index) => {
        // Expand rows that have more than one trade (expandable rows)
        if (trade.trades.length > 1) {
          initialExpanded[index.toString()] = true;
        }
      });
      setExpanded(initialExpanded);
      setHasInitializedExpanded(true);
    } else if (!config?.expandByDefault && hasInitializedExpanded) {
      // Reset flag when expandByDefault is disabled
      setHasInitializedExpanded(false);
    }
  }, [config?.expandByDefault, groupedTrades, hasInitializedExpanded]);

  // Helper function to extract all trade IDs from groupedTrades (across all pages)
  const getAllTradeIds = useMemo(() => {
    return groupedTrades.flatMap((row) => {
      const subTradeIds = row.trades.map((t) => t.id);
      // Only include group row ID if it's not empty (i.e., it's an actual trade, not a group)
      const groupId =
        row.id && row.id !== "" ? [row.id] : [];
      return [...groupId, ...subTradeIds];
    });
  }, [groupedTrades]);

  const calculateTotalsForRows = (rows: ExtendedTrade[]) => {
    let totalPnl = 0;
    let totalCommission = 0;
    let totalQuantity = 0;

    rows.forEach((row) => {
      // If row has sub-trades, sum from sub-trades
      if (row.trades.length > 0) {
        row.trades.forEach((trade) => {
          totalPnl += trade.pnl || 0;
          totalCommission += trade.commission || 0;
          totalQuantity += trade.quantity || 0;
        });
      } else {
        // If no sub-trades, use the row's own values
        totalPnl += row.pnl || 0;
        totalCommission += row.commission || 0;
        totalQuantity += row.quantity || 0;
      }
    });

    return { totalPnl, totalCommission, totalQuantity };
  };

  // Check if all trades across all pages are selected
  const areAllTradesSelected = useMemo(() => {
    if (getAllTradeIds.length === 0) return false;
    return getAllTradeIds.every((id) => selectedTrades.includes(id));
  }, [getAllTradeIds, selectedTrades]);

  const allColumns = useMemo<ColumnDef<ExtendedTrade>[]>(
    () => [
      {
        id: "select",
        header: ({ table }) => {
          return (
            <Checkbox
              checked={areAllTradesSelected}
              onCheckedChange={(value) => {
                if (value) {
                  // Select all trades across all pages
                  setSelectedTrades([...getAllTradeIds]);
                  // Also select all rows on current page for visual consistency
                  table.toggleAllPageRowsSelected(true);
                } else {
                  // Deselect all trades
                  setSelectedTrades([]);
                  table.toggleAllPageRowsSelected(false);
                }
              }}
              aria-label="Select all"
              className="translate-y-[2px] mr-2"
            />
          );
        },
        cell: ({ row }) => {
          // Get all trade IDs for this row including subrows (only actual trades, not group rows)
          const subTradeIds = row.original.trades.map((t) => t.id);
          const groupId =
            row.original.id && row.original.id !== ""
              ? [row.original.id]
              : [];
          const tradeIds = [...groupId, ...subTradeIds];
          // Check if all trade IDs for this row are selected
          const isRowSelected = tradeIds.every((id) => selectedTrades.includes(id));
          
          return (
            <Checkbox
              checked={isRowSelected}
              onCheckedChange={(value) => {
                row.toggleSelected(!!value);
                setSelectedTrades((prev) =>
                  value
                    ? [...prev, ...tradeIds.filter((id) => !prev.includes(id))]
                    : prev.filter((id) => !tradeIds.includes(id)),
                );
              }}
              aria-label="Select row"
              className="translate-y-[2px] mr-2"
            />
          );
        },
        enableSorting: false,
        enableHiding: false,
        size: 40,
      },
      {
        id: "expand",
        header: () => null,
        cell: ({ row }) => {
          const trade = row.original;
          if (trade.trades.length <= 1) return null;

          return (
            <Button
              variant="ghost"
              size="icon"
              onClick={row.getToggleExpandedHandler()}
              className="h-7 w-7 hover:bg-transparent sm:h-8 sm:w-8"
            >
              {row.getIsExpanded() ? (
                <ChevronDown className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              )}
            </Button>
          );
        },
        size: 40,
      },
      {
        id: "accounts",
        header: () => (
          <Button
            variant="ghost"
            size="sm"
            className="-ml-3 h-8 data-[state=open]:bg-accent"
          >
            {t("trade-table.accounts")}
          </Button>
        ),
        cell: ({ row }) => {
          const trade = row.original;
          const accounts = trade.accountNumber.split(":");
          return (
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1">
                <Popover>
                  <PopoverTrigger asChild>
                    <div
                      className="flex h-6 w-fit max-w-48 cursor-pointer items-center justify-center truncate rounded-[4px] bg-muted px-2 text-xs font-medium transition-colors hover:bg-muted/80"
                      title={accounts.length === 1 ? accounts[0] : undefined}
                    >
                      {accounts.length === 1
                        ? accounts[0]
                        : `+${accounts.length}`}
                    </div>
                  </PopoverTrigger>
                  <PopoverContent
                    className="w-fit p-0"
                    align="start"
                    side="right"
                  >
                    <ScrollArea className="h-36 rounded-md border">
                      {accounts.map((account) => (
                        <div
                          key={`account-${account}`}
                          className="px-3 py-2 text-sm hover:bg-muted/50 cursor-default"
                        >
                          {account}
                        </div>
                      ))}
                    </ScrollArea>
                  </PopoverContent>
                </Popover>
              </div>
            </div>
          );
        },
        size: 120,
      },
      {
        accessorKey: "entryDate",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("trade-table.entryDate")}
            tableId="trade-table"
          />
        ),
        cell: ({ row }) =>
          formatInTimeZone(
            new Date(row.original.entryDate),
            timezone,
            "yyyy-MM-dd",
          ),
        sortingFn: (rowA, rowB, columnId) => {
          const a = new Date(rowA.getValue(columnId)).getTime();
          const b = new Date(rowB.getValue(columnId)).getTime();
          return a < b ? -1 : a > b ? 1 : 0;
        },
        size: 120,
      },
      {
        accessorKey: "instrument",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("trade-table.instrument")}
            tableId="trade-table"
          />
        ),
        size: 120,
        cell: ({ row }) => {
          const trade = row.original;
          const tradeIds =
            trade.trades.length > 0
              ? trade.trades.map((t) => t.id)
              : [trade.id];

          return (
            <div className="text-right">
              <EditableInstrumentCell
                value={trade.instrument}
                tradeIds={tradeIds}
                onUpdate={updateTrades}
              />
            </div>
          );
        },
      },
      {
        accessorKey: "direction",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("trade-table.direction")}
            tableId="trade-table"
          />
        ),
        size: 100,
        cell: ({ row }) => {
          return (
            <div className="text-right font-medium">
              {row.original.side?.toUpperCase()}
            </div>
          );
        },
        sortingFn: (rowA, rowB, columnId) => {
          const a = rowA.original.side?.toUpperCase() || "";
          const b = rowB.original.side?.toUpperCase() || "";

          // Sort LONG before SHORT
          if (a === "LONG" && b === "SHORT") return -1;
          if (a === "SHORT" && b === "LONG") return 1;

          // Alphabetical fallback for any other values
          return a < b ? -1 : a > b ? 1 : 0;
        },
      },
      {
        accessorKey: "entryPrice",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("trade-table.entryPrice")}
            tableId="trade-table"
          />
        ),
        cell: ({ row }) => {
          const entryPrice = parseFloat(row.original.entryPrice);
          return (
            <div className="text-right font-medium">
              ${entryPrice.toFixed(2)}
            </div>
          );
        },
        size: 100,
      },
      {
        accessorKey: "closePrice",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("trade-table.exitPrice")}
            tableId="trade-table"
          />
        ),
        cell: ({ row }) => {
          const exitPrice = parseFloat(row.original.closePrice);
          return (
            <div className="text-right font-medium">
              ${exitPrice.toFixed(2)}
            </div>
          );
        },
        size: 100,
      },
      {
        accessorKey: "timeInPosition",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("trade-table.positionTime")}
            tableId="trade-table"
          />
        ),
        cell: ({ row }) => {
          const timeInPosition = row.original.timeInPosition || 0;
          return <div>{parsePositionTime(timeInPosition)}</div>;
        },
        sortingFn: (rowA, rowB, columnId) => {
          const a = rowA.original.timeInPosition || 0;
          const b = rowB.original.timeInPosition || 0;
          return a - b;
        },
        size: 120,
      },
      {
        accessorKey: "entryTime",
        accessorFn: (row) => row.entryDate,
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("trade-table.entryTime")}
            tableId="trade-table"
          />
        ),
        cell: ({ row }) => {
          const trade = row.original;
          const tradeIds =
            trade.trades.length > 0
              ? trade.trades.map((t) => t.id)
              : [trade.id];

          return (
            <EditableTimeCell
              value={trade.entryDate}
              tradeIds={tradeIds}
              fieldType="entryDate"
              onUpdate={updateTrades}
            />
          );
        },
        size: 120,
      },
      {
        accessorKey: "closeDate",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("trade-table.exitTime")}
            tableId="trade-table"
          />
        ),
        cell: ({ row }) => {
          const trade = row.original;
          const tradeIds =
            trade.trades.length > 0
              ? trade.trades.map((t) => t.id)
              : [trade.id];

          return (
            <EditableTimeCell
              value={trade.closeDate}
              tradeIds={tradeIds}
              fieldType="closeDate"
              onUpdate={updateTrades}
            />
          );
        },
        size: 120,
      },
      {
        accessorKey: "pnl",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("trade-table.pnl")}
            tableId="trade-table"
          />
        ),
        cell: ({ row }) => {
          const pnl = row.original.pnl;
          return (
            <div className="text-right font-medium">
              <span
                className={cn(pnl >= 0 ? "text-green-600" : "text-red-600")}
              >
                {pnl.toFixed(2)}
              </span>
            </div>
          );
        },
        sortingFn: "basic",
        size: 100,
      },
      {
        accessorKey: "commission",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title="Commission"
            tableId="trade-table"
          />
        ),
        cell: ({ row }) => {
          const commission = row.original.commission;
          return (
            <div className="text-right font-medium">
              ${commission.toFixed(2)}
            </div>
          );
        },
        size: 100,
      },
      {
        accessorKey: "quantity",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("trade-table.quantity")}
            tableId="trade-table"
          />
        ),
        cell: ({ row }) => {
          const quantity = row.original.quantity;
          return (
            <div className="text-right font-medium">
              {quantity.toLocaleString()}
            </div>
          );
        },
        sortingFn: "basic",
        size: 100,
      },
      {
        id: "ticksAndPoints",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={
              showPoints ? t("trade-table.points") : t("trade-table.ticks")
            }
            tableId="trade-table"
            showFilter={true}
            showToggle={true}
            toggleLabel={t("table.showPoints")}
            toggleValue={showPoints}
            onToggleChange={setShowPoints}
          />
        ),
        accessorFn: (row) => {
          const calculation = calculateTicksAndPointsForGroupedTrade(
            row,
            tickDetails,
          );
          return showPoints ? calculation.points : calculation.ticks;
        },
        cell: ({ row }) => {
          const calculation = calculateTicksAndPointsForGroupedTrade(
            row.original,
            tickDetails,
          );
          const value = showPoints ? calculation.points : calculation.ticks;
          return (
            <div className="text-right font-medium">
              <span
                className={cn(value >= 0 ? "text-green-600" : "text-red-600")}
              >
                {showPoints ? value.toFixed(2) : value}
              </span>
            </div>
          );
        },
        sortingFn: "basic",
        size: 100,
        filterFn: (row, columnId, filterValue) => {
          const value = row.getValue(columnId) as number;
          const { min, max } = filterValue as { min?: number; max?: number };

          if (min !== undefined && value < min) return false;
          if (max !== undefined && value > max) return false;
          return true;
        },
      },
      {
        id: "image",
        header: ({ column }) => (
          <Button
            variant="ghost"
            size="sm"
            className="-ml-3 h-8 data-[state=open]:bg-accent"
          >
            {t("trade-table.image")}
          </Button>
        ),
        cell: ({ row }) => {
          const trade = row.original;
          const tradeIds =
            trade.trades.length > 0
              ? trade.trades.map((t) => t.id)
              : [trade.id];
          return (
            <div className="flex gap-2">
              <div className="relative h-7 w-7 sm:h-10 sm:w-10">
                <TradeImageEditor trade={trade} tradeIds={tradeIds} />
              </div>
            </div>
          );
        },
      },
      {
        id: "tags",
        header: () => <TagsColumnHeader />,
        cell: ({ row }) => {
          const trade = row.original;
          const tradeIds =
            trade.trades.length > 0
              ? trade.trades.map((t) => t.id)
              : [trade.id];
          return (
            <div className="min-w-[200px]">
              <TradeTag trade={trade} tradeIds={tradeIds} />
            </div>
          );
        },
        size: 200,
      },
      {
        accessorKey: "comment",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("trade-table.comment")}
            tableId="trade-table"
          />
        ),
        cell: ({ row }) => {
          const trade = row.original;
          const tradeIds =
            trade.trades.length > 0
              ? trade.trades.map((t) => t.id)
              : [trade.id];
          return (
            <div className="min-w-[200px]">
              <TradeComment
                tradeIds={tradeIds}
                comment={
                  trade.trades.length > 0
                    ? trade.trades[0].comment
                    : trade.comment
                }
                commentUndecryptable={
                  trade.trades.length > 0
                    ? trade.trades.some(
                        (item) =>
                          (item as { commentUndecryptable?: boolean })
                            .commentUndecryptable,
                      )
                    : Boolean(
                        (trade as { commentUndecryptable?: boolean })
                          .commentUndecryptable,
                      )
                }
              />
            </div>
          );
        },
        size: 200,
      },
      {
        accessorKey: "videoUrl",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("trade-table.videoUrl")}
            tableId="trade-table"
          />
        ),
        cell: ({ row }) => {
          const trade = row.original;
          const tradeIds =
            trade.trades.length > 0
              ? trade.trades.map((t) => t.id)
              : [trade.id];
          return (
            <div className="min-w-[200px]">
              <TradeVideoUrl
                tradeIds={tradeIds}
                videoUrl={
                  trade.trades.length > 0
                    ? trade.trades[0].videoUrl
                    : trade.videoUrl
                }
                onVideoUrlChange={async (videoUrl) => {
                  await updateTrades(tradeIds, { videoUrl });
                }}
              />
            </div>
          );
        },
        size: 200,
      },
    ],
    [t, timezone, tags, expanded, tickDetails, showPoints, getAllTradeIds, areAllTradesSelected, selectedTrades],
  );

  // Filter columns based on config
  const columns = useMemo<ColumnDef<ExtendedTrade>[]>(() => {
    if (!config?.columns || config.columns.length === 0) {
      return allColumns;
    }
    return allColumns.filter((col) => {
      const columnId = getColumnDefId(col);
      return columnId && config.columns!.includes(columnId as string);
    });
  }, [allColumns, config?.columns]);

  // Force all columns visible when column config is disabled
  const effectiveColumnVisibility = config?.disableColumnConfig ? {} : columnVisibility;

  const table = useReactTable({
    data: groupedTrades,
    columns,
    state: {
      sorting,
      columnFilters,
      columnVisibility: effectiveColumnVisibility,
      expanded,
      pagination: {
        pageIndex,
        pageSize,
      },
    },
    paginateExpandedRows: false,
    autoResetPageIndex: false, // Prevents pageIndex from resetting on data change
    onExpandedChange: setExpanded,
    onPaginationChange: handlePaginationChange,
    getSubRows: (row) => row.trades,
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getRowCanExpand: (row) => row.original.trades.length > 0,
    getExpandedRowModel: getExpandedRowModel(),
    onSortingChange: handleSortingChange,
    onColumnFiltersChange: handleColumnFiltersChange,
    onColumnVisibilityChange: handleColumnVisibilityChange,
    defaultColumn: {
      size: 400,
      minSize: 100,
    },
  });

  // Keep pageIndex in range when filters/data shrink (autoResetPageIndex is off).
  // Uses the table's filtered page count so column filters are respected — clamping
  // against the unfiltered groupedTrades length would leave pageIndex past the last
  // visible page after filters narrow the row set, showing an empty body.
  React.useEffect(() => {
    const maxPageIndex = Math.max(0, table.getPageCount() - 1);
    if (pageIndex > maxPageIndex) {
      setPageIndex(maxPageIndex);
    }
  }, [table, groupedTrades.length, pageSize, pageIndex, columnFilters]);

  const currentPageTotals = calculateTotalsForRows(
    table.getPaginationRowModel().rows.map((row) => row.original),
  );

  // Get style values from config
  const cardStyle = config?.style
    ? {
        height:
          typeof config.style.height === "number"
            ? `${config.style.height}px`
            : config.style.height,
        width:
          typeof config.style.width === "number"
            ? `${config.style.width}px`
            : config.style.width,
      }
    : {};

  // Determine if Card header should be shown (default to true if not specified)
  // Note: This only controls the Card header, not the table column headers
  const showHeader = config?.showHeader !== false;
  const isMobile = useIsMobile();
  const [tableScrollElement, setTableScrollElement] =
    useState<HTMLDivElement | null>(null);

  const columnConfigTrigger = isMobile ? (
    <Button variant="outline" size="icon" className="h-8 w-8 shrink-0">
      <Settings className="h-4 w-4" />
      <span className="sr-only">{t("trade-table.resetConfig")}</span>
    </Button>
  ) : undefined;

  // Visible columns are used for rendering header/body/footer so hidden columns don't create gaps
  const visibleColumns = table.getVisibleLeafColumns();

  return (
    <Card
      className="h-full flex min-w-0 flex-col w-full"
      style={cardStyle}
    >
      {showHeader && (
        <CardHeader className="border-b shrink-0 p-2 sm:p-4">
        <div className="flex w-full min-w-0 flex-col gap-2 sm:gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex min-w-0 items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <CardTitle className="line-clamp-1 text-sm sm:text-base">
                {t("trade-table.title")}
              </CardTitle>
              <InfoBubble
                side="top"
                iconClassName="size-3.5 sm:size-4"
              >
                <p>{t("trade-table.description")}</p>
              </InfoBubble>
            </div>
            {isMobile && !config?.disableColumnConfig && (
              <ColumnConfigDialog tableId="trade-table" trigger={columnConfigTrigger} />
            )}
          </div>
          <div className="grid w-full min-w-0 grid-cols-2 gap-1.5 sm:grid-cols-2 sm:gap-2 xl:flex xl:w-auto xl:flex-wrap xl:items-center xl:justify-end">
            {selectedTrades.length > 0 && (
              <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
                <AlertDialogTrigger asChild>
                  <Button
                    variant="destructive"
                    className="col-span-2 h-8 w-full max-w-full text-xs font-normal whitespace-nowrap sm:col-span-1 sm:h-10 sm:text-sm xl:w-auto"
                    onClick={() => setShowDeleteDialog(true)}
                  >
                    <Trash className="mr-2 h-4 w-4" />
                    {t("trade-table.deleteSelected")}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t("trade-table.deleteConfirmTitle")}</AlertDialogTitle>
                    <AlertDialogDescription>
                      {t("trade-table.deleteConfirmDescription", {
                        count: selectedTrades.length,
                      })}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>
                      {t("trade-table.deleteConfirmCancel")}
                    </AlertDialogCancel>
                    <AlertDialogAction onClick={handleDeleteTrades}>
                      {t("trade-table.deleteConfirmConfirm")}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
            {config?.groupTrades !== false && selectedTrades.length >= 2 && (
              <Button
                variant="outline"
                className="col-span-2 h-8 w-full max-w-full text-xs font-normal whitespace-nowrap sm:col-span-1 sm:h-10 sm:text-sm xl:w-auto"
                onClick={handleGroupTrades}
              >
                {t("trade-table.groupTrades")}
              </Button>
            )}
            {config?.groupTrades !== false && selectedTrades.length > 0 && (
              <Button
                variant="outline"
                className="col-span-2 h-8 w-full max-w-full text-xs font-normal whitespace-nowrap sm:col-span-1 sm:h-10 sm:text-sm xl:w-auto"
                onClick={handleUngroupTrades}
              >
                {t("trade-table.ungroupTrades")}
              </Button>
            )}
            <BulkTagActions selectedTradeIds={selectedTrades} trades={trades} />
            {config?.groupTrades !== false && (
              <Select
                value={groupingMode}
                onValueChange={(
                  value: "time" | "instrument" | "account" | "creationDate",
                ) => handleGroupingModeChange(value)}
              >
                <SelectTrigger className="h-8 w-full min-w-0 max-w-full text-xs sm:h-10 sm:text-sm xl:w-[180px] xl:max-w-[250px]">
                  <SelectValue
                    placeholder={t("trade-table.groupingMode.label")}
                    className="truncate"
                  />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="time">
                    {t("trade-table.groupingMode.time")}
                  </SelectItem>
                  <SelectItem value="instrument">
                    {t("trade-table.groupingMode.instrument")}
                  </SelectItem>
                  <SelectItem value="account">
                    {t("trade-table.groupingMode.account")}
                  </SelectItem>
                  <SelectItem value="creationDate">
                    {t("trade-table.groupingMode.creationDate")}
                  </SelectItem>
                </SelectContent>
              </Select>
            )}
            {config?.groupTrades !== false && (
              <Select
                value={groupingGranularity.toString()}
                onValueChange={(value) =>
                  handleGroupingGranularityChange(parseInt(value))
                }
                disabled={groupingMode !== "time"}
              >
                <SelectTrigger className="h-8 w-full min-w-0 max-w-full text-xs sm:h-10 sm:text-sm xl:w-[180px] xl:max-w-[250px]">
                  <div className="flex items-center w-full">
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Info
                            className="h-4 w-4 text-muted-foreground hover:text-foreground transition-colors cursor-help mr-2 shrink-0"
                            onClick={(e) => e.stopPropagation()}
                          />
                        </TooltipTrigger>
                        <TooltipContent side="top" className="z-50">
                          <p>{t("trade-table.granularity.tooltip")}</p>
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                    <SelectValue
                      placeholder={
                        groupingMode === "time"
                          ? t("trade-table.granularity.label")
                          : t("trade-table.granularity.disabledLabel")
                      }
                      className="truncate"
                    />
                  </div>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="0">
                    {t("trade-table.granularity.exact")}
                  </SelectItem>
                  <SelectItem value="5">
                    {t("trade-table.granularity.fiveSeconds")}
                  </SelectItem>
                  <SelectItem value="10">
                    {t("trade-table.granularity.tenSeconds")}
                  </SelectItem>
                  <SelectItem value="30">
                    {t("trade-table.granularity.thirtySeconds")}
                  </SelectItem>
                  <SelectItem value="60">
                    {t("trade-table.granularity.oneMinute")}
                  </SelectItem>
                </SelectContent>
              </Select>
            )}
            {!config?.disableColumnConfig && !isMobile && (
              <ColumnConfigDialog tableId="trade-table" trigger={columnConfigTrigger} />
            )}
          </div>
        </div>
      </CardHeader>
      )}
      <CardContent ref={setTableScrollElement} className="flex-1 min-h-0 overflow-auto p-0">
        <div className="relative w-full min-w-max">
          <table
            className="w-full border-separate border-spacing-0 caption-bottom text-sm"
            style={{ minWidth: table.getTotalSize() }}
          >
            <thead className="sticky top-0 z-10 bg-muted/90 backdrop-blur-xs shadow-xs border-b [&_tr]:border-b">
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr
                    key={headerGroup.id}
                    className="border-b transition-colors hover:bg-muted/50 data-[state=selected]:bg-muted"
                  >
                    {headerGroup.headers.map((header) => (
                      <th
                        key={header.id}
                        className="whitespace-nowrap px-2 py-1 text-left text-xs font-semibold bg-muted/90 border-r border-border last:border-r-0 first:border-l h-8 sm:h-12 sm:px-3 sm:py-2 sm:text-sm align-middle text-muted-foreground [&:has([role=checkbox])]:pr-0"
                        style={{ width: header.getSize() }}
                      >
                        {header.isPlaceholder
                          ? null
                          : flexRender(
                              header.column.columnDef.header,
                              header.getContext(),
                            )}
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>

            <TradeTableVirtualBody
              table={table}
              scrollElement={tableScrollElement}
              columnCount={visibleColumns.length}
              compact={isMobile}
            />
            <tfoot className="sticky bottom-0 z-10 bg-muted/90 backdrop-blur-xs border-t-2 border-border">
              <tr className="border-b transition-colors">
                {visibleColumns.map((column, index) => {
                  const columnId = column.id;
                  
                  // Find the first non-select/expand column for "Total" label
                  const firstDataColumnIndex = visibleColumns.findIndex(
                    (col) => {
                      const id = col.id;
                      return id !== "select" && id !== "expand";
                    }
                  );
                  const isFirstDataColumn = index === firstDataColumnIndex;

                  // Show "Total" label in the first data column
                  if (isFirstDataColumn) {
                    return (
                      <td
                        key={columnId || index}
                        className={cn(
                          "px-2 py-1.5 align-middle whitespace-nowrap text-xs font-semibold border-r border-border/50 last:border-r-0 first:border-l sm:px-3 sm:py-2 sm:text-sm",
                        )}
                        style={{ width: column.getSize() }}
                      >
                        {t("trade-table.subtotal")}
                      </td>
                    );
                  }

                  // Empty cells for select and expand columns
                  if (columnId === "select" || columnId === "expand") {
                    return (
                      <td
                        key={columnId || index}
                        className={cn(
                          "px-2 py-1.5 align-middle whitespace-nowrap text-xs border-r border-border/50 last:border-r-0 sm:px-3 sm:py-2 sm:text-sm",
                        )}
                      style={{ width: column.getSize() }}
                      />
                    );
                  }

                  // Show totals for numeric columns
                  if (columnId === "pnl") {
                    return (
                      <td
                        key={columnId}
                        className={cn(
                          "px-2 py-1.5 align-middle whitespace-nowrap text-xs font-semibold text-right border-r border-border/50 last:border-r-0 sm:px-3 sm:py-2 sm:text-sm",
                        )}
                      style={{ width: column.getSize() }}
                      >
                        <span
                          className={cn(
                            currentPageTotals.totalPnl >= 0 ? "text-green-600" : "text-red-600"
                          )}
                        >
                          {currentPageTotals.totalPnl.toFixed(2)}
                        </span>
                      </td>
                    );
                  }

                  if (columnId === "commission") {
                    return (
                      <td
                        key={columnId}
                        className={cn(
                          "px-2 py-1.5 align-middle whitespace-nowrap text-xs font-semibold text-right border-r border-border/50 last:border-r-0 sm:px-3 sm:py-2 sm:text-sm",
                        )}
                      style={{ width: column.getSize() }}
                      >
                        ${currentPageTotals.totalCommission.toFixed(2)}
                      </td>
                    );
                  }

                  if (columnId === "quantity") {
                    return (
                      <td
                        key={columnId}
                        className={cn(
                          "px-2 py-1.5 align-middle whitespace-nowrap text-xs font-semibold text-right border-r border-border/50 last:border-r-0 sm:px-3 sm:py-2 sm:text-sm",
                        )}
                      style={{ width: column.getSize() }}
                      >
                        {currentPageTotals.totalQuantity.toLocaleString()}
                      </td>
                    );
                  }

                  // Empty cells for other columns
                  return (
                    <td
                      key={columnId || index}
                      className={cn(
                        "px-2 py-1.5 align-middle whitespace-nowrap text-xs border-r border-border/50 last:border-r-0 sm:px-3 sm:py-2 sm:text-sm",
                      )}
                      style={{ width: column.getSize() }}
                    />
                  );
                })}
              </tr>
            </tfoot>
          </table>
        </div>
      </CardContent>
      <CardFooter className="flex shrink-0 items-center justify-between gap-2 border-t bg-background px-2 py-1.5 sm:px-4 sm:py-3">
        <div className="text-xs text-muted-foreground sm:text-sm">
          {t("trade-table.totalTrades", { count: groupedTrades.length })}
        </div>
        <div className="flex items-center gap-1 sm:gap-2">
          <Button
            variant="outline"
            size="icon"
            className="h-7 w-7 sm:h-8 sm:w-8"
            onClick={() => table.previousPage()}
            disabled={!table.getCanPreviousPage()}
            aria-label={t("trade-table.previous")}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="min-w-[4.5rem] text-center text-xs whitespace-nowrap sm:text-sm">
            {isMobile
              ? `${table.getState().pagination.pageIndex + 1}/${table.getPageCount()}`
              : t("trade-table.pageInfo", {
                  current: table.getState().pagination.pageIndex + 1,
                  total: table.getPageCount(),
                })}
          </span>
          <Button
            variant="outline"
            size="icon"
            className="h-7 w-7 sm:h-8 sm:w-8"
            onClick={() => table.nextPage()}
            disabled={!table.getCanNextPage()}
            aria-label={t("trade-table.next")}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
          {isMobile ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="icon"
                  className="h-7 w-7 sm:h-8 sm:w-8"
                  aria-label={t("trade-table.pageSize")}
                >
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onClick={() => {
                    const newPageSize = pageSize + 10;
                    handlePageSizeChange(newPageSize);
                    table.setPageSize(newPageSize);
                  }}
                >
                  {t("trade-table.pageSize")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    handlePageSizeChange(DEFAULT_TRADE_TABLE_PAGE_SIZE);
                    table.resetPageSize();
                    table.setPageIndex(0);
                  }}
                >
                  {t("trade-table.resetPageSize")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    // Never persist 0 — Show All while empty would blank the table on reload
                    const maxPageSize = Math.max(
                      groupedTrades.length,
                      DEFAULT_TRADE_TABLE_PAGE_SIZE,
                    );
                    handlePageSizeChange(maxPageSize);
                    table.setPageSize(maxPageSize);
                    table.setPageIndex(0);
                  }}
                >
                  {t("trade-table.maxPageSize")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <>
              <Button
                variant="outline"
                size="sm"
                className="hidden min-w-0 sm:inline-flex"
                onClick={() => {
                  const newPageSize = pageSize + 10;
                  handlePageSizeChange(newPageSize);
                  table.setPageSize(newPageSize);
                }}
              >
                {t("trade-table.pageSize")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="hidden min-w-0 sm:inline-flex"
                onClick={() => {
                  handlePageSizeChange(DEFAULT_TRADE_TABLE_PAGE_SIZE);
                  table.resetPageSize();
                  table.setPageIndex(0);
                }}
              >
                {t("trade-table.resetPageSize")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="hidden min-w-0 sm:inline-flex"
                onClick={() => {
                  // Never persist 0 — Show All while empty would blank the table on reload
                  const maxPageSize = Math.max(
                    groupedTrades.length,
                    DEFAULT_TRADE_TABLE_PAGE_SIZE,
                  );
                  handlePageSizeChange(maxPageSize);
                  table.setPageSize(maxPageSize);
                  table.setPageIndex(0);
                }}
              >
                {t("trade-table.maxPageSize")}
              </Button>
            </>
          )}
        </div>
      </CardFooter>

      {showBulkEdit && (
        <BulkEditPanel
          selectedTrades={selectedTrades}
          onUpdate={updateTrades}
          onFinish={() => {}}
          onClose={() => setShowBulkEdit(false)}
        />
      )}
    </Card>
  );
}
