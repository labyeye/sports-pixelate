import React, { useCallback, useEffect, useState } from 'react';
import {
  FlatList,
  ScrollView,
  View,
  Text,
  RefreshControl,
  StyleSheet,
  TouchableOpacity,
  Alert,
  Modal,
  ActivityIndicator,
  Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ArrowUpDown,
  Plus,
  X,
  Calendar,
  Clock,
  Package,
  } from 'lucide-react-native';
import {
  bookingAPI,
  facilityAPI,
  studentAPI,
  inventoryAPI,
} from '../api/client';
import {
  Card,
  EmptyState,
  LoadingView,
  Badge,
  Button,
  FilterPills,
  SortSheet,
  LoadMoreFooter,
  SortOption,
  TextField,
  SectionTitle,
  } from '../components/ui';
import { colors, FONT } from '../theme/colors';
import SlideInCard from '../components/motion/SlideInCard';
import ScreenHeader, { headerBtn } from '../components/ScreenHeader';
import { getErrorMessage } from '../utils/format';
import { notifyError } from '../utils/notifyError';
import ExportAction from '../components/common/ExportAction';

function toDateStr(d: Date) {
  return d.toISOString().slice(0, 10);
}

const EMPTY_BOOKING_FORM = {
  facilityId: '',
  studentId: '',
  date: toDateStr(new Date()),
  startTime: '09:00',
  endTime: '10:00',
};

const STATUS_COLORS: Record<string, string> = {
  confirmed: colors.green,
  completed: colors.blue,
  cancelled: colors.red,
};

const STATUS_OPTIONS = [
  { value: '', label: 'All' },
  { value: 'confirmed', label: 'Confirmed' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
];

const SORT_OPTIONS: SortOption[] = [
  { key: 'date', label: 'Date' },
  { key: 'fee', label: 'Fee' },
  { key: 'createdAt', label: 'Date Added' },
];

export default function BookingsScreen() {
  const [bookings, setBookings] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);

  const [status, setStatus] = useState('');
  const [sortBy, setSortBy] = useState('date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [sortVisible, setSortVisible] = useState(false);

  const [formVisible, setFormVisible] = useState(false);
  const [bookingForm, setBookingForm] = useState(EMPTY_BOOKING_FORM);
  const [facilities, setFacilities] = useState<any[]>([]);
  const [students, setStudents] = useState<any[]>([]);
  const [creating, setCreating] = useState(false);
  const [inventory, setInventory] = useState<any[]>([]);
  const [gear, setGear] = useState<Record<string, number>>({});
  const [returningId, setReturningId] = useState<string | null>(null);

  const fetchPage = useCallback(
    (pageNum: number) =>
      bookingAPI.getAll({
        page: String(pageNum),
        limit: '20',
        ...(status ? { status } : {}),
        sortBy,
        sortDir,
      }),
    [status, sortBy, sortDir],
  );

  const load = useCallback(() => {
    return fetchPage(1).then((res: any) => {
      setBookings(res.data || []);
      setPage(1);
      setHasMore((res.page || 1) < (res.pages || 1));
    });
  }, [fetchPage]);

  useEffect(() => {
    setLoading(true);
    load()
      .catch(notifyError)
      .finally(() => setLoading(false));
  }, [load]);

  const onRefresh = async () => {
    setRefreshing(true);
    await load().catch(notifyError);
    setRefreshing(false);
  };

  const onLoadMore = async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const next = page + 1;
      const res: any = await fetchPage(next);
      setBookings(prev => [...prev, ...(res.data || [])]);
      setPage(next);
      setHasMore(next < (res.pages || 1));
    } catch {
      // ignore, user can retry by scrolling again
    } finally {
      setLoadingMore(false);
    }
  };

  const openAdd = () => {
    setBookingForm(EMPTY_BOOKING_FORM);
    setGear({});
    setFormVisible(true);
    inventoryAPI
      .getAll({ limit: '200' })
      .then((r: any) => setInventory(r.data || []))
      .catch(notifyError);
    facilityAPI
      .getAll()
      .then((r: any) => setFacilities(r.data || []))
      .catch(notifyError);
    studentAPI
      .getAll({ limit: '500' })
      .then((r: any) => setStudents(r.data || []))
      .catch(notifyError);
  };

  const submitBooking = async () => {
    if (!bookingForm.facilityId) {
      Alert.alert('Missing field', 'Choose a facility');
      return;
    }
    setCreating(true);
    try {
      const items = Object.entries(gear)
        .filter(([, q]) => q > 0)
        .map(([itemId, quantity]) => ({ itemId, quantity }));
      const res: any = await bookingAPI.create({ ...bookingForm, items });
      if (res.payment?.amount > 0) {
        Alert.alert(
          'Booking fee',
          `Pay ₹${res.payment.amount} by UPI or at the club.`,
          res.payment.upiUri
            ? [
                { text: 'Later', style: 'cancel' },
                { text: 'Pay with UPI', onPress: () => Linking.openURL(res.payment.upiUri).catch(() => {}) },
              ]
            : undefined,
        );
      }
      setFormVisible(false);
      await load();
    } catch (e: unknown) {
      Alert.alert('Error', (e as Error)?.message || 'Could not create booking');
    } finally {
      setCreating(false);
    }
  };

  const handleReturn = async (id: string) => {
    setReturningId(id);
    try {
      await bookingAPI.returnItems(id);
      await load();
    } catch (e: unknown) {
      Alert.alert('Error', (e as Error)?.message || 'Could not record return');
    } finally {
      setReturningId(null);
    }
  };

  const handleCancel = (id: string) => {
    Alert.alert(
      'Cancel Booking',
      'Are you sure you want to cancel this booking?',
      [
        { text: 'No', style: 'cancel' },
        {
          text: 'Yes, Cancel',
          style: 'destructive',
          onPress: async () => {
            setCancellingId(id);
            try {
              await bookingAPI.cancel(id);
              await load();
            } catch (e: unknown) {
              Alert.alert(
                'Error',
                getErrorMessage(e) || 'Failed to cancel booking',
              );
            } finally {
              setCancellingId(null);
            }
          },
        },
      ],
    );
  };

  if (loading) return <LoadingView />;

  return (
    <SafeAreaView edges={['top']} style={styles.screen}>
      <ScreenHeader
        title="Bookings"
        right={
          <>
            <ExportAction
              name="bookings"
              rows={bookings}
              cols={[
                { header: 'Facility', value: (r: any) => r.facility?.name },
                { header: 'Student', value: (r: any) => `${r.student?.firstName || ''} ${r.student?.lastName || ''}`.trim() },
                { header: 'Date', value: (r: any) => String(r.date || '').slice(0, 10) },
                { header: 'Start', value: (r: any) => r.startTime },
                { header: 'End', value: (r: any) => r.endTime },
                { header: 'Fee', value: (r: any) => r.fee },
                { header: 'Status', value: (r: any) => r.status },
                { header: 'Payment', value: (r: any) => r.paymentStatus },
              ]}
            />
            <View
              style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
            >
              <TouchableOpacity
                onPress={() => setSortVisible(true)}
                style={headerBtn}
                hitSlop={8}
              >
                <ArrowUpDown size={22} color={colors.black} />
              </TouchableOpacity>
              <TouchableOpacity onPress={openAdd} style={headerBtn} hitSlop={8}>
                <Plus size={24} color={colors.blue} />
              </TouchableOpacity>
            </View>
          </>
        }
      />
      <View style={{ padding: 16, paddingBottom: 0, flex: 1 }}>
        <Text style={styles.subtitle}>Facility bookings and schedules</Text>


        <FilterPills
          options={STATUS_OPTIONS}
          value={status}
          onChange={setStatus}
        />

        <FlatList
          data={bookings}
          keyExtractor={b => b._id}
          contentContainerStyle={{ paddingBottom: 24, gap: 12 }}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
          }
          onEndReached={onLoadMore}
          onEndReachedThreshold={0.4}
          ListFooterComponent={
            <LoadMoreFooter loading={loadingMore} hasMore={hasMore} />
          }
          ListEmptyComponent={<EmptyState title="No bookings found" />}
          renderItem={({ item: b, index }) => (
            <SlideInCard index={index}>
              <Card>
                <View style={styles.cardHeaderRow}>
                  <Text style={styles.name}>
                    {b.facility?.name || 'Facility'}
                  </Text>
                  <Badge
                    label={b.status}
                    color={STATUS_COLORS[b.status] || colors.muted}
                  />
                </View>
                <Text style={styles.dateText}>
                  {b.date
                    ? new Date(b.date).toLocaleDateString('en-IN', {
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric',
                      })
                    : '—'}{' '}
                  · {b.startTime}–{b.endTime}
                </Text>
                <Text style={styles.feeText}>
                  {b.fee > 0 ? `₹${b.fee.toLocaleString('en-IN')}` : 'Free'}
                </Text>
                {(b.items || []).length > 0 && (
                  <View style={styles.gearWrap}>
                    {b.items.map((l: any) => (
                      <View
                        key={l._id}
                        style={[
                          styles.gearChip,
                          {
                            backgroundColor: l.returnedAt
                              ? '#00C48C26'
                              : '#FA731C26',
                          },
                        ]}
                      >
                        <Package size={11} color={colors.black} />
                        <Text style={styles.gearChipText}>
                          {l.item?.name || 'Item'} × {l.quantity}
                          {l.returnedAt ? ' · returned' : ' · out'}
                        </Text>
                      </View>
                    ))}
                  </View>
                )}
                {(b.items || []).some((l: any) => !l.returnedAt) &&
                  b.status !== 'cancelled' && (
                    <View style={{ marginBottom: 10 }}>
                      <Button
                        title="Record Return"
                        onPress={() => handleReturn(b._id)}
                        color={colors.green}
                        loading={returningId === b._id}
                      />
                    </View>
                  )}
                {b.status === 'confirmed' && (
                  <Button
                    title="Cancel Booking"
                    onPress={() => handleCancel(b._id)}
                    color={colors.red}
                    variant="outline"
                    loading={cancellingId === b._id}
                  />
                )}
              </Card>
            </SlideInCard>
          )}
        />
      </View>

      <SortSheet
        visible={sortVisible}
        onClose={() => setSortVisible(false)}
        options={SORT_OPTIONS}
        sortBy={sortBy}
        sortDir={sortDir}
        onApply={(key, dir) => {
          setSortBy(key);
          setSortDir(dir);
          setSortVisible(false);
        }}
      />

      <Modal
        visible={formVisible}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setFormVisible(false)}
      >
        <SafeAreaView edges={['top']} style={styles.screen}>
          <View style={styles.formHeader}>
            <Text style={styles.formTitle}>New Booking</Text>
            <TouchableOpacity onPress={() => setFormVisible(false)} hitSlop={8}>
              <X size={22} color={colors.black} />
            </TouchableOpacity>
          </View>
          <ScrollView
            contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
          >
            <SectionTitle title="Facility" />
            <ScrollView style={styles.pickList} nestedScrollEnabled>
              {facilities.length === 0 ? (
                <Text style={styles.emptyPickText}>Loading facilities…</Text>
              ) : (
                facilities.map((f: any) => {
                  const selected = bookingForm.facilityId === f._id;
                  return (
                    <TouchableOpacity
                      key={f._id}
                      onPress={() =>
                        setBookingForm(p => ({ ...p, facilityId: f._id }))
                      }
                      style={[
                        styles.pickRow,
                        selected && styles.pickRowSelected,
                      ]}
                    >
                      <Text
                        style={[
                          styles.pickRowText,
                          selected && { color: colors.white },
                        ]}
                      >
                        {f.name}
                      </Text>
                    </TouchableOpacity>
                  );
                })
              )}
            </ScrollView>

            <SectionTitle title="Student (optional)" />
            <ScrollView style={styles.pickList} nestedScrollEnabled>
              {students.map((s: any) => {
                const selected = bookingForm.studentId === s._id;
                return (
                  <TouchableOpacity
                    key={s._id}
                    onPress={() =>
                      setBookingForm(p => ({
                        ...p,
                        studentId: selected ? '' : s._id,
                      }))
                    }
                    style={[styles.pickRow, selected && styles.pickRowSelected]}
                  >
                    <Text
                      style={[
                        styles.pickRowText,
                        selected && { color: colors.white },
                      ]}
                    >
                      {s.firstName} {s.lastName}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <SectionTitle title="Equipment from inventory (optional)" />
            <ScrollView style={styles.pickList} nestedScrollEnabled>
              {inventory.filter((i: any) => i.availableQuantity > 0).length ===
              0 ? (
                <Text style={styles.emptyPickText}>No stock available</Text>
              ) : (
                inventory
                  .filter((i: any) => i.availableQuantity > 0)
                  .map((i: any) => {
                    const qty = gear[i._id] || 0;
                    return (
                      <View key={i._id} style={styles.gearRow}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.pickRowText}>{i.name}</Text>
                          <Text style={styles.gearAvail}>
                            {i.availableQuantity} available
                          </Text>
                        </View>
                        <TouchableOpacity
                          onPress={() =>
                            setGear(g => ({
                              ...g,
                              [i._id]: Math.max(0, (g[i._id] || 0) - 1),
                            }))
                          }
                          style={styles.stepBtn}
                        >
                          <Text style={styles.stepText}>−</Text>
                        </TouchableOpacity>
                        <Text style={styles.stepQty}>{qty}</Text>
                        <TouchableOpacity
                          onPress={() =>
                            setGear(g => ({
                              ...g,
                              [i._id]: Math.min(
                                i.availableQuantity,
                                (g[i._id] || 0) + 1,
                              ),
                            }))
                          }
                          style={styles.stepBtn}
                        >
                          <Text style={styles.stepText}>+</Text>
                        </TouchableOpacity>
                      </View>
                    );
                  })
              )}
            </ScrollView>

            <TextField
              label="Date"
              value={bookingForm.date}
              onChangeText={v => setBookingForm(p => ({ ...p, date: v }))}
              placeholder="YYYY-MM-DD"
              required
              icon={Calendar}
            />
            <TextField
              label="Start Time"
              value={bookingForm.startTime}
              onChangeText={v => setBookingForm(p => ({ ...p, startTime: v }))}
              placeholder="09:00"
              icon={Clock}
            />
            <TextField
              label="End Time"
              value={bookingForm.endTime}
              onChangeText={v => setBookingForm(p => ({ ...p, endTime: v }))}
              placeholder="10:00"
              icon={Clock}
            />
            <Button
              title={creating ? 'Booking...' : 'Confirm Booking'}
              onPress={submitBooking}
              disabled={creating}
            />
            {creating && (
              <ActivityIndicator
                style={{ marginTop: 12 }}
                color={colors.blue}
              />
            )}
          </ScrollView>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.white },
  kpiGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  title: {
    fontSize: 24,
    fontWeight: '400',
    color: colors.black,
    fontFamily: FONT.bold,
  },
  subtitle: { color: colors.muted, marginTop: 2 },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: 12,
    gap: 10,
  },
  sortBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.white,
    borderWidth: 2,
    borderRadius: 8,
    borderRightWidth: 5,
    borderBottomWidth: 5,
    borderRightColor: '#0A0A0A',
    borderBottomColor: '#0A0A0A',
    borderColor: colors.black,
  },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.blue,
    borderWidth: 2,
    borderRadius: 8,
    borderRightWidth: 5,
    borderBottomWidth: 5,
    borderRightColor: '#0A0A0A',
    borderBottomColor: '#0A0A0A',
    borderColor: colors.black,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  addBtnText: {
    color: colors.white,
    fontSize: 12,
    fontWeight: '400',
    fontFamily: FONT.bold,
    textTransform: 'uppercase',
  },
  formHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 2,
    borderBottomColor: colors.black,
    backgroundColor: colors.white,
  },
  formTitle: {
    fontSize: 17,
    fontWeight: '400',
    color: colors.black,
    fontFamily: FONT.bold,
  },
  pickList: {
    borderWidth: 2,
    borderRightWidth: 5,
    borderBottomWidth: 5,
    borderRightColor: '#0A0A0A',
    borderBottomColor: '#0A0A0A',
    borderRadius: 8,
    borderColor: colors.black,
    marginBottom: 14,
    maxHeight: 180,
  },
  pickRow: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  pickRowSelected: { backgroundColor: colors.blue },
  pickRowText: { fontFamily: FONT.medium, fontSize: 14, color: colors.black },
  emptyPickText: {
    fontFamily: FONT.medium,
    color: colors.muted,
    fontSize: 13,
    padding: 12,
  },
  gearWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  gearChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 2,
    borderColor: colors.black,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  gearChipText: { fontFamily: FONT.bold, fontSize: 10, color: colors.black },
  gearRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  gearAvail: { fontFamily: FONT.medium, fontSize: 11, color: colors.muted },
  stepBtn: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.black,
    borderRadius: 8,
  },
  stepText: { fontFamily: FONT.bold, fontSize: 16, color: colors.black },
  stepQty: {
    fontFamily: FONT.bold,
    fontSize: 14,
    minWidth: 20,
    textAlign: 'center',
    color: colors.black,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  name: {
    fontSize: 16,
    fontWeight: '400',
    color: colors.black,
    fontFamily: FONT.bold,
  },
  dateText: { color: colors.muted, fontSize: 12, marginTop: 4 },
  feeText: {
    fontWeight: '400',
    color: colors.black,
    fontSize: 15,
    marginTop: 8,
    marginBottom: 12,
  },
});
